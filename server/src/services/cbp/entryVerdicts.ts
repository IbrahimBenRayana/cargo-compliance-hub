/**
 * Apply CBP's entry responses (native go-live 4.2; audit D5).
 *
 * AX settles the entry summary, only for the transmission still pending. SX
 * settles the certified cargo release of the summary CBP holds; which stored
 * SX that is, is always worked out from all of them (cargoRelease). The
 * entry's status is derived from both (entryLifecycle).
 *
 * Every change is made in one transaction that locks the entry, and works the
 * release out again. So a late, repeated or failed message, a change that
 * never left and a crash all end in the same place, whatever came first.
 *
 * An acceptance to announce is marked on its transmission in that same
 * transaction and cleared once it is announced; the sweeper repeats whatever
 * a crash left. Billing is idempotent at the database.
 *
 * A rejected replace or delete is the exception: the entry keeps its status
 * because the accepted summary stays on file, but people still hear that CBP
 * refused the change, in those words, and never that the entry was accepted.
 *
 * The entry's payload can hold unsent edits, so each accepted summary is kept
 * as acceptedVersion. A rejected replace falls back to it and keeps the edits
 * in rejectedPayload to fix and resend.
 */
import { isDeepStrictEqual } from 'node:util';
import { Prisma, type AbiDocument } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { notify } from '../notifications.js';
import { emitWebhook } from '../webhooks.js';
import { billShipment } from '../shipmentBilling.js';
import { extractDenormFromPayload } from '../abiDocumentMapper.js';
import { releaseForHeld, type ReleaseAnswer } from './cargoRelease.js';
import { deriveEntryStatus, entryStateOnReleaseVerdict, entryStateOnSummaryVerdict } from './entryLifecycle.js';
import type { ResponseSummary } from './responses.js';

interface AcceptedEntryVersion {
  payload: Prisma.InputJsonValue;
  releaseRequested: boolean;
  transmissionId?: string;
  /** The versions it replaced, newest first. */
  replaced?: string[];
}
type Tx = Prisma.TransactionClient;
type Settled = {
  /** Announcements to make once the transaction is committed. */
  announce: Array<() => Promise<void>>;
  /** The stored release answer that counts, and the transmission it is about. */
  release: { messageId: string; transmissionId: string } | null;
};
const NOTHING: Settled = { announce: [], release: null };

const versionOf = (doc: AbiDocument) => doc.acceptedVersion as unknown as AcceptedEntryVersion | null;

/** The transmission of the summary CBP holds; not the last one after a rejected change. */
export function heldTransmissionId(doc: Pick<AbiDocument, 'cbpState' | 'pendingAction' | 'lastTransmissionId' | 'acceptedVersion'>): string | null {
  if (doc.cbpState !== 'ON_FILE') return null;
  // Accepted before versions recorded their transmission: the latest settled one.
  return (doc.acceptedVersion as AcceptedEntryVersion | null)?.transmissionId ?? (doc.pendingAction ? null : doc.lastTransmissionId);
}

/** CBP accepted everything asked of the summary it holds, whatever change is waiting. */
function acceptedInFull(doc: AbiDocument): boolean {
  const releaseRequested = doc.pendingAction ? versionOf(doc)?.releaseRequested ?? doc.releaseRequested : doc.releaseRequested;
  return doc.cbpState === 'ON_FILE' && deriveEntryStatus({ ...doc, pendingAction: null, releaseRequested }) === 'ACCEPTED';
}

/** Whether an entry's lastError is CBP refusing a change, not its release. */
export function isRefusedChange(lastError: string | null): boolean {
  try {
    return Boolean((JSON.parse(lastError ?? 'null') as { action?: string } | null)?.action);
  } catch {
    return false; // plain text
  }
}

const reasonOf = (summary: ResponseSummary, action?: string) =>
  JSON.stringify({ summary: summary.narrative ?? 'Rejected by CBP', ...(action && { action }), errors: summary.conditions });

/** CBP's answer to the entry summary (AX). */
export async function applyEntryVerdict(opts: { docId: string; transmissionId: string; summary: ResponseSummary }): Promise<void> {
  if (opts.summary.application !== 'AX') return;
  await settle(opts.docId, (tx, doc) => settleSummary(tx, doc, opts));
}

/**
 * A cargo release answer (SX), already stored on its inbound row. Returns the
 * transmission it is about, or null while it does not count.
 */
export async function applyCargoRelease(opts: { docId: string; messageId: string }): Promise<string | null> {
  const { release } = await settle(opts.docId, (tx, doc) => settleRelease(tx, doc, { deliveredId: opts.messageId }));
  return release?.messageId === opts.messageId ? release.transmissionId : null;
}

async function settle(docId: string, run: (tx: Tx, doc: AbiDocument) => Promise<Settled>): Promise<Settled> {
  const settled = await prisma.$transaction(async (tx) => {
    const doc = await lockEntry(tx, docId);
    return doc ? run(tx, doc) : NOTHING;
  });
  await afterSettling(docId, settled);
  return settled;
}

/** For whoever settles an entry inside its own transaction: call once that is committed. */
export async function afterSettling(docId: string, settled: Settled): Promise<void> {
  for (const announce of settled.announce) await announce();
  await announceOwed(docId);
}

/** Answers, sends and undos of one entry take turns from here to the end of the transaction. */
async function lockEntry(tx: Tx, docId: string): Promise<AbiDocument | null> {
  await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = ${docId}::uuid FOR UPDATE`;
  return tx.abiDocument.findUnique({ where: { id: docId } });
}

async function settleSummary(tx: Tx, before: AbiDocument, opts: { transmissionId: string; summary: ResponseSummary }): Promise<Settled> {
  const { summary, transmissionId } = opts;
  if (summary.verdict !== 'ACCEPTED' && summary.verdict !== 'REJECTED') return NOTHING;
  // The summary verdict only counts while that transaction is pending.
  if (before.lastTransmissionId !== transmissionId || !before.pendingAction) return NOTHING;

  const change = before.pendingAction === 'ADD' ? null : before.pendingAction;
  const refusedChange = summary.verdict === 'REJECTED' ? change : null;
  const fallback = refusedChange === 'REPLACE' ? versionOf(before) : null;
  if (refusedChange === 'REPLACE' && !fallback) {
    logger.warn({ docId: before.id }, '[CBP] Rejected replace of an entry with no accepted version on record; its data was left as sent');
  }
  const newVersion = summary.verdict === 'ACCEPTED' && change !== 'DELETE';
  const replaced = change ? [before.cbpState === 'ON_FILE' ? versionOf(before)?.transmissionId : null, ...(versionOf(before)?.replaced ?? [])].filter((id) => id != null) : [];
  const next = entryStateOnSummaryVerdict(fallback ? { ...before, releaseRequested: fallback.releaseRequested } : before, summary.verdict);

  const doc = await tx.abiDocument.update({
    where: { id: before.id },
    data: {
      status: next.status,
      cbpState: next.cbpState,
      pendingAction: next.pendingAction,
      entrySummaryStatus: next.entrySummaryStatus,
      respondedAt: new Date(),
      // The entry page needs to know when it was a change that CBP refused, not the entry.
      // An accepted summary settles whatever an unconfirmed send left here.
      lastError: summary.verdict === 'REJECTED' ? reasonOf(summary, refusedChange ?? undefined) : null,
      ...(fallback && {
        payload: fallback.payload,
        ...extractDenormFromPayload(fallback.payload),
        releaseRequested: fallback.releaseRequested,
        // Resending what CBP holds carries no edits; keep the ones already saved.
        ...(!isDeepStrictEqual(before.payload, fallback.payload) && { rejectedPayload: before.payload as Prisma.InputJsonValue }),
      }),
      ...(newVersion && {
        acceptedVersion: { payload: before.payload, releaseRequested: before.releaseRequested, transmissionId, ...(replaced.length > 0 && { replaced }) } as unknown as Prisma.InputJsonValue,
        rejectedPayload: Prisma.DbNull,
      }),
    },
  });

  const settled = await settleRelease(tx, doc, { before, newVersion });
  if (summary.verdict === 'ACCEPTED') return settled;
  return { ...settled, announce: [() => announceRejected(before, transmissionId, summary, refusedChange), ...settled.announce] };
}

/**
 * Bring the release of the summary CBP holds in line with its stored answers.
 * `before` is the entry as the caller found it, when it changed it since; a
 * `newVersion` is announced even if the one before was accepted too.
 * `deliveredId` is the message being handled, whose reason is news.
 */
export async function settleRelease(
  tx: Tx,
  doc: AbiDocument,
  { before = doc, newVersion = false, deliveredId }: { before?: AbiDocument; newVersion?: boolean; deliveredId?: string } = {},
): Promise<Settled> {
  const heldId = heldTransmissionId(doc);
  // CBP cancelled the entry: final, whatever release arrives or is handled late.
  if (!heldId || doc.cargoReleaseStatus === 'CANCELLED') return NOTHING;

  const transmissions = await tx.cbpTransmission.findMany({
    where: { entityType: 'abi_document', entityId: doc.id },
    select: { id: true, status: true, createdAt: true, userDataTag: true },
  });
  const stored = await tx.cbpInboundMessage.findMany({
    where: { matchedEntityType: 'abi_document', matchedEntityId: doc.id, application: 'SX' },
    select: { id: true, parsed: true, receivedAt: true, userDataTag: true, transmissionId: true },
  });
  const answers: Array<ReleaseAnswer & { summary: ResponseSummary; filedUnder: string | null }> = [];
  for (const m of stored) {
    const summary = m.parsed as unknown as ResponseSummary | null;
    if (!summary) continue;
    const about = m.userDataTag ? transmissions.find((t) => t.userDataTag === m.userDataTag)?.id ?? null : null;
    answers.push({ id: m.id, verdict: summary.verdict, about, receivedAt: m.receivedAt, summary, filedUnder: m.transmissionId });
  }
  // A replacement keeps the release of the version before it until CBP answers its own.
  let about = heldId;
  let answer: (typeof answers)[number] | null = null;
  for (about of [heldId, ...(versionOf(doc)?.replaced ?? [])]) {
    answer = releaseForHeld({
      heldId: about, pendingId: doc.pendingAction ? doc.lastTransmissionId : null, current: doc.cargoReleaseStatus, transmissions, answers,
    });
    if (answer) break;
  }

  let after = doc;
  const announce: Settled['announce'] = [];
  if (answer) {
    if (answer.filedUnder !== about) await tx.cbpInboundMessage.update({ where: { id: answer.id }, data: { transmissionId: about } });
    after = await writeRelease(tx, doc, answer, answer.id === deliveredId);
    if (after.status === 'REJECTED' && after.cargoReleaseStatus === 'REJECTED' && after !== doc && before.status !== 'REJECTED') {
      announce.push(() => announceRejected(doc, answer.id, answer.summary, null));
    }
  }
  if (acceptedInFull(after) && (newVersion || !acceptedInFull(before))) await oweAnnouncement(tx, heldId);
  return { announce, release: answer && { messageId: answer.id, transmissionId: about } };
}

async function writeRelease(tx: Tx, doc: AbiDocument, answer: { verdict: string; summary: ResponseSummary }, delivered: boolean): Promise<AbiDocument> {
  const verdict = answer.verdict as 'ACCEPTED' | 'REJECTED';
  const changed = doc.cargoReleaseStatus !== verdict;
  const reason = verdict === 'REJECTED' ? reasonOf(answer.summary) : null;
  // The same rejection again must not hide why CBP refused a change, or what a change being sent cleared.
  const newReason = reason !== null && doc.lastError !== reason && (changed || delivered || (!doc.pendingAction && !isRefusedChange(doc.lastError)));
  if (!changed && !newReason) return doc;
  const next = entryStateOnReleaseVerdict(doc, verdict);
  return tx.abiDocument.update({
    where: { id: doc.id },
    data: {
      status: next.status,
      cargoReleaseStatus: verdict,
      respondedAt: new Date(),
      ...(newReason && { lastError: reason }),
      // An accepted release answers the rejection of the same release.
      ...(verdict === 'ACCEPTED' && doc.cargoReleaseStatus === 'REJECTED' && !isRefusedChange(doc.lastError) && { lastError: null }),
    },
  });
}

const oweAnnouncement = (tx: Tx, id: string) => tx.cbpTransmission.updateMany({ where: { id }, data: { acceptanceOwed: true } });

/** Announce an acceptance CBP gave, once no change is waiting. Safe to repeat. */
export async function announceOwed(docId: string): Promise<void> {
  const owed = await prisma.cbpTransmission.findMany({ where: { entityType: 'abi_document', entityId: docId, acceptanceOwed: true }, select: { id: true } });
  if (owed.length === 0) return;
  const doc = await prisma.abiDocument.findUnique({ where: { id: docId } });
  // Another change is in flight: what the entry is shows once that settles.
  if (doc?.pendingAction) return;
  // CBP can have cancelled or rejected it since, or taken a newer version.
  const held = doc?.status === 'ACCEPTED' ? heldTransmissionId(doc) : null;
  if (doc && held && owed.some((t) => t.id === held)) await announceEntryAccepted(doc, held);
  await prisma.cbpTransmission.updateMany({ where: { id: { in: owed.map((t) => t.id) } }, data: { acceptanceOwed: false } });
}

async function announceRejected(doc: AbiDocument, sourceId: string, summary: ResponseSummary, refusedChange: string | null): Promise<void> {
  const change = refusedChange && (refusedChange === 'REPLACE' ? 'Replace' : 'Delete');
  const ref = doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  // CBP lists warnings next to the errors that caused the rejection.
  const causes = summary.conditions.filter((c) => c.blocking);
  const reasons = (causes.length > 0 ? causes : summary.conditions).map((c) => c.narrative).join('; ') || summary.narrative || 'see details';
  await notify({
    kind: 'entry_rejected',
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title: change ? `Entry ${change} Rejected by CBP` : 'Entry Rejected by CBP',
    message: change
      ? `CBP rejected the ${change.toLowerCase()} of entry ${ref}: ${reasons}. The accepted entry stays on file at CBP, so the change is not in effect.`
      : `Entry ${ref} was rejected by CBP: ${reasons}.`,
    linkUrl: `/abi-documents/${doc.id}`,
    metadata: { entryNumber: ref, entryType: doc.entryType, mbolNumber: doc.mbolNumber },
    abiDocumentId: doc.id,
    dedupeKey: `abi_${doc.id}_${sourceId}_rejected`,
  });
  emitWebhook(doc.orgId, 'entry.rejected', {
    abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber,
    ...(refusedChange && { action: refusedChange, onFile: true }),
  });
}

/** Tell the org and bill the shipment: CBP accepted everything asked of it. */
async function announceEntryAccepted(
  doc: { id: string; orgId: string; entryNumber: string | null; entryType: string; mbolNumber: string | null },
  transmissionId: string,
): Promise<void> {
  const ref = doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  await notify({
    kind: 'entry_accepted',
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title: 'Entry Accepted by CBP',
    message: `Entry ${ref} has been accepted by CBP.`,
    linkUrl: `/abi-documents/${doc.id}`,
    metadata: { entryNumber: ref, entryType: doc.entryType, mbolNumber: doc.mbolNumber },
    abiDocumentId: doc.id,
    dedupeKey: `abi_${doc.id}_${transmissionId}_accepted`,
  });
  emitWebhook(doc.orgId, 'entry.accepted', { abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber });
  // Priced by what was filed: shipmentBilling reads the entry's ISF link itself.
  await billShipment({ abiDocumentId: doc.id }, doc.orgId);
}
