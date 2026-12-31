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
 * The entry remembers which stored SX set its release (releaseAnswerId), so an
 * answer is news once, however often it is handled or counted again.
 *
 * The notices of a rejection are stored in that transaction too.
 *
 * CBP can reject, inactivate or cancel a summary it accepted (UC): that takes
 * the place of the acceptance until CBP accepts a newer version.
 *
 * An acceptance to announce is marked on its transmission in that same
 * transaction and cleared once it is announced; the sweeper repeats whatever
 * a crash left. Whatever CBP accepted is billed, even if it rejected or
 * cancelled the entry before we could say so; billing is idempotent at the
 * database.
 *
 * A rejected replace or delete is the exception: the entry keeps its status,
 * but people still hear that CBP refused the change, in those words, and never
 * that the entry was accepted. After a rejected delete the summary stays on
 * file. After a rejected replace we cannot know: CBP deletes it while it is in
 * Trade Control and keeps it once under CBP Control (AE/AX guide v1.14,
 * response usage note c, the "implicit" delete; seen on CERT Dec 25 2026:
 * the next replace came back ADDED, not REPLACED). Sending again as R works
 * either way, since R adds or replaces (10-record).
 *
 * The entry's payload can hold unsent edits, so each accepted summary is kept
 * as acceptedVersion. A rejected replace falls back to it and keeps the edits
 * in rejectedPayload to fix and resend.
 */
import { isDeepStrictEqual } from 'node:util';
import { Prisma, type AbiDocument } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { changesBetween } from '../history/changes.js';
import { record, systemActor } from '../history/record.js';
import { notifyIn, notifyOrThrow } from '../notifications.js';
import { emitWebhook } from '../webhooks.js';
import { billShipment } from '../shipmentBilling.js';
import { extractDenormFromPayload } from '../abiDocumentMapper.js';
import { releaseOnFile, type ReleaseAnswer } from './cargoRelease.js';
import { deriveEntryStatus, endedByCbp, entryStateOnReleaseVerdict, entryStateOnSummaryVerdict } from './entryLifecycle.js';
import type { ResponseSummary } from './responses.js';

interface AcceptedEntryVersion {
  payload: Prisma.InputJsonValue;
  releaseRequested: boolean;
  /** Versions accepted before clients were kept have none. */
  clientId?: string | null;
  transmissionId?: string;
  /** When CBP's acceptance reached us; versions accepted before this was kept have none. */
  acceptedAt?: string;
  /** The versions it replaced, newest first. */
  replaced?: string[];
}
type Tx = Prisma.TransactionClient;
type Settled = {
  /** What is left of announcing a rejection once it is committed; its notices are stored with it. */
  announce: Array<() => void>;
  /** The stored release answer that counts, and the transmission it is about. */
  release: { messageId: string; transmissionId: string | null } | null;
};
const NOTHING: Settled = { announce: [], release: null };

const versionOf = (doc: AbiDocument) => doc.acceptedVersion as unknown as AcceptedEntryVersion | null;

type HeldFields = Pick<AbiDocument, 'id' | 'cbpState' | 'pendingAction' | 'lastTransmissionId' | 'acceptedVersion' | 'lastError'>;

/** The transmission of the summary CBP holds; not the last one after a rejected change. */
export async function heldTransmissionId(doc: HeldFields, db: Tx = prisma): Promise<string | null> {
  if (doc.cbpState !== 'ON_FILE') return null;
  const recorded = (doc.acceptedVersion as AcceptedEntryVersion | null)?.transmissionId;
  if (recorded) return recorded;
  // Accepted before versions recorded their transmission: the last one CBP accepted.
  const accepted = await db.cbpInboundMessage.findFirst({
    where: { matchedEntityType: 'abi_document', matchedEntityId: doc.id, application: 'AX', transmissionId: { not: null }, parsed: { path: ['verdict'], equals: 'ACCEPTED' } },
    orderBy: { receivedAt: 'desc' },
    select: { transmissionId: true },
  });
  if (accepted) return accepted.transmissionId;
  return doc.pendingAction || refusalIn(doc.lastError) ? null : doc.lastTransmissionId;
}

/** CBP accepted everything asked of the summary it holds, whatever change is waiting. */
function acceptedInFull(doc: AbiDocument): boolean {
  const releaseRequested = doc.pendingAction ? versionOf(doc)?.releaseRequested ?? doc.releaseRequested : doc.releaseRequested;
  return doc.cbpState === 'ON_FILE' && deriveEntryStatus({ ...doc, pendingAction: null, releaseRequested }) === 'ACCEPTED';
}

interface Reason {
  summary: string;
  errors: unknown;
  /** The change CBP refused; not set when it is about the entry or its release. */
  action?: string;
  /** When CBP's refusal of that change reached us. */
  at?: string;
  /** The refusal (as stored) that a later release rejection took the place of. */
  refused?: string;
}

function reasonIn(lastError: string | null): Reason | null {
  try {
    const parsed = JSON.parse(lastError ?? 'null') as Reason | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null; // plain text
  }
}

/** Why CBP refused a change, when that is or was what lastError says. */
function refusalIn(lastError: string | null): string | null {
  const reason = reasonIn(lastError);
  return reason?.action ? lastError : reason?.refused ?? null;
}

const reasonOf = (summary: ResponseSummary, about: Pick<Reason, 'action' | 'at' | 'refused'> = {}) =>
  JSON.stringify({ summary: summary.narrative ?? 'Rejected by CBP', ...about, errors: summary.conditions } satisfies Reason);

/** CBP's answer to the entry summary (AX). */
export async function applyEntryVerdict(opts: { docId: string; transmissionId: string; summary: ResponseSummary; receivedAt?: Date }): Promise<void> {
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

/** What CBP can do to a summary it accepted (UC disposition types). */
const REVOKED: Record<string, string> = { 4: 'REJECTED', 5: 'INACTIVATED', 6: 'CANCELLED' };

/**
 * What CBP did to the version it accepted at that time, by the notices since;
 * an earlier one was about a version it has replaced. An end is final, whatever
 * comes after it.
 */
async function revokedSince(tx: Tx, docId: string, accepted: Date): Promise<string | null> {
  const notices = await tx.cbpInboundMessage.findMany({
    where: { matchedEntityType: 'abi_document', matchedEntityId: docId, application: 'UC', receivedAt: { gte: accepted } },
    select: { parsed: true },
  });
  const done = notices.map((m) => REVOKED[(m.parsed as unknown as ResponseSummary | null)?.notices?.[0]?.code ?? '']);
  return ['CANCELLED', 'INACTIVATED', 'REJECTED'].find((status) => done.includes(status)) ?? null;
}

/**
 * A notice about an entry summary (UC), already stored on its inbound row:
 * bring the summary CBP holds in line with it. Returns the transmission it is
 * about, whether CBP still had that version when we handled it, and whether CBP
 * surely has it on file (null: we cannot tell).
 */
export async function applySummaryRevocation(docId: string, receivedAt: Date): Promise<{ about: string | null; current: boolean; onFile: true | null }> {
  let result: { about: string | null; current: boolean; onFile: true | null } = { about: null, current: false, onFile: null };
  await settle(docId, async (tx, doc) => {
    if (doc.cbpState !== 'ON_FILE') {
      // Not accepted yet as far as we know: its acceptance is still to be handled.
      result = { about: doc.cbpState === 'DELETED' ? await versionAt(tx, docId, receivedAt) : null, current: doc.cbpState === 'NOT_ON_FILE', onFile: null };
      return NOTHING;
    }
    const held = await heldTransmissionId(doc, tx);
    const recorded = versionOf(doc)?.acceptedAt;
    const acceptance = recorded ? { receivedAt: new Date(recorded) } : held && await tx.cbpInboundMessage.findFirst({
      where: { matchedEntityType: 'abi_document', matchedEntityId: docId, application: 'AX', transmissionId: held, parsed: { path: ['verdict'], equals: 'ACCEPTED' } },
      orderBy: { receivedAt: 'asc' },
      select: { receivedAt: true },
    });
    // Not known when CBP accepted it: only this notice is sure to count.
    const accepted = acceptance ? acceptance.receivedAt : receivedAt;
    const current = receivedAt >= accepted;
    result = { about: current ? held : await versionAt(tx, docId, receivedAt), current, onFile: doc.pendingAction || doc.onFileUncertain ? null : true };
    const entrySummaryStatus = await revokedSince(tx, docId, accepted);
    if (!entrySummaryStatus || entrySummaryStatus === doc.entrySummaryStatus) return NOTHING;
    // Older notices do not count when we do not know the acceptance; an end stays one.
    if (entrySummaryStatus === 'REJECTED' && endedByCbp(doc)) return NOTHING;
    await tx.abiDocument.update({
      where: { id: docId },
      // While a change is waiting the entry says so; the answer to it settles the rest.
      data: { entrySummaryStatus, ...(!doc.pendingAction && { status: deriveEntryStatus({ ...doc, entrySummaryStatus }), respondedAt: new Date() }) },
    });
    return NOTHING;
  });
  return result;
}

/** The version CBP held at that time: the last add or replace it had accepted. */
async function versionAt(tx: Tx, docId: string, at: Date): Promise<string | null> {
  const acceptance = await tx.cbpInboundMessage.findFirst({
    where: {
      matchedEntityType: 'abi_document', matchedEntityId: docId, application: 'AX', receivedAt: { lte: at },
      parsed: { path: ['verdict'], equals: 'ACCEPTED' }, transmission: { action: { not: 'D' } },
    },
    orderBy: { receivedAt: 'desc' },
    select: { transmissionId: true },
  });
  return acceptance?.transmissionId ?? null;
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
  for (const announce of settled.announce) announce();
  await announceOwed(docId);
}

/** Answers, sends and undos of one entry take turns from here to the end of the transaction. */
async function lockEntry(tx: Tx, docId: string): Promise<AbiDocument | null> {
  await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = ${docId}::uuid FOR UPDATE`;
  return tx.abiDocument.findUnique({ where: { id: docId } });
}

/** The add or replace that was waiting when CBP cancelled the entry (SO 23), when its acceptance is handled only now. */
async function changeBeforeEnd(tx: Tx, doc: AbiDocument, transmissionId: string, verdict: string): Promise<string | null> {
  if (doc.cargoReleaseStatus !== 'CANCELLED' || verdict !== 'ACCEPTED' || versionOf(doc)?.transmissionId === transmissionId) return null;
  const sent = await tx.cbpTransmission.findUnique({ where: { id: transmissionId }, select: { action: true } });
  return { A: 'ADD', R: 'REPLACE' }[sent?.action ?? ''] ?? null;
}

async function settleSummary(tx: Tx, entry: AbiDocument, opts: { transmissionId: string; summary: ResponseSummary; receivedAt?: Date }): Promise<Settled> {
  const { summary, transmissionId } = opts;
  if (summary.verdict !== 'ACCEPTED' && summary.verdict !== 'REJECTED') return NOTHING;
  // The summary verdict only counts while that transaction is pending.
  if (entry.lastTransmissionId !== transmissionId) return NOTHING;
  const pendingAction = entry.pendingAction ?? await changeBeforeEnd(tx, entry, transmissionId, summary.verdict);
  if (!pendingAction) return NOTHING;
  const before = { ...entry, pendingAction };

  const change = before.pendingAction === 'ADD' ? null : before.pendingAction;
  const refusedChange = summary.verdict === 'REJECTED' ? change : null;
  const fallback = refusedChange === 'REPLACE' ? versionOf(before) : null;
  if (refusedChange === 'REPLACE' && !fallback) {
    logger.warn({ docId: before.id }, '[CBP] Rejected replace of an entry with no accepted version on record; its data was left as sent');
  }
  // A restored database can miss a client added after its backup.
  const heldClient = fallback?.clientId ? await tx.client.findFirst({ where: { id: fallback.clientId, orgId: before.orgId }, select: { id: true } }) : null;
  const newVersion = summary.verdict === 'ACCEPTED' && change !== 'DELETE';
  // What was sent; before sends kept it, the entry itself is all there is.
  const kept = newVersion ? (await tx.cbpTransmission.findUnique({ where: { id: transmissionId }, select: { payloadSnapshot: true } }))?.payloadSnapshot : null;
  const sent = (kept ?? before) as Pick<AbiDocument, 'payload' | 'releaseRequested' | 'clientId'>;
  const replaced = change ? [await heldTransmissionId(before, tx), ...(versionOf(before)?.replaced ?? [])].filter((id) => id != null) : [];
  // A rejected release was about the version CBP has now replaced.
  const from = { ...before, ...(newVersion && before.cargoReleaseStatus === 'REJECTED' && { cargoReleaseStatus: null }) };
  const answered = entryStateOnSummaryVerdict(fallback ? { ...from, releaseRequested: fallback.releaseRequested } : from, summary.verdict);
  // CBP can have rejected or ended this version already, in a notice handled before its acceptance.
  const receivedAt = opts.receivedAt ?? new Date();
  const revoked = newVersion ? await revokedSince(tx, before.id, receivedAt) : null;
  if (newVersion) {
    await tx.cbpInboundMessage.updateMany({
      where: { matchedEntityType: 'abi_document', matchedEntityId: before.id, application: 'UC', receivedAt: { gte: receivedAt } },
      data: { transmissionId },
    });
  }
  const next = revoked ? { ...answered, entrySummaryStatus: revoked, status: deriveEntryStatus({ ...answered, entrySummaryStatus: revoked }) } : answered;

  const doc = await tx.abiDocument.update({
    where: { id: before.id },
    data: {
      status: next.status,
      cbpState: next.cbpState,
      pendingAction: next.pendingAction,
      entrySummaryStatus: next.entrySummaryStatus,
      ...(from.cargoReleaseStatus !== before.cargoReleaseStatus && { cargoReleaseStatus: null, releaseAnswerId: null }),
      respondedAt: new Date(),
      onFileUncertain: refusedChange === 'REPLACE' || (before.onFileUncertain && summary.verdict === 'REJECTED'),
      // The entry page needs to know when it was a change that CBP refused, not the entry.
      // An accepted summary settles whatever an unconfirmed send left here.
      lastError: summary.verdict === 'REJECTED' ? reasonOf(summary, refusedChange ? { action: refusedChange, at: receivedAt.toISOString() } : {}) : before.cargoReleaseStatus === 'CANCELLED' ? before.lastError : null,
      ...(fallback && {
        payload: fallback.payload,
        ...extractDenormFromPayload(fallback.payload),
        releaseRequested: fallback.releaseRequested,
        ...(fallback.clientId !== undefined && { clientId: heldClient?.id ?? null }),
        // Resending what CBP holds carries no edits; keep the ones already saved.
        ...(!isDeepStrictEqual(before.payload, fallback.payload) && { rejectedPayload: before.payload as Prisma.InputJsonValue }),
      }),
      ...(newVersion && {
        acceptedVersion: { payload: sent.payload, releaseRequested: sent.releaseRequested, clientId: sent.clientId, transmissionId, acceptedAt: receivedAt.toISOString(), ...(replaced.length > 0 && { replaced }) } as unknown as Prisma.InputJsonValue,
        rejectedPayload: Prisma.DbNull,
      }),
    },
  });

  if (fallback) {
    const changes = changesBetween({ client_id: before.clientId, payload: before.payload }, { client_id: doc.clientId, payload: doc.payload });
    if (changes.list.length > 0) await record(tx, systemActor(before.orgId), { action: 'entry.change_undone', entityType: 'abi_document', entityId: before.id, changes });
  }

  const announce = summary.verdict === 'REJECTED' ? [await announceRejected(tx, before, transmissionId, summary, refusedChange)] : [];
  const settled = await settleRelease(tx, doc, { before, newVersion });
  return { ...settled, announce: [...announce, ...settled.announce] };
}

/**
 * Bring the release of the summary CBP holds in line with its stored answers.
 * `before` is the entry as people last knew it, when the caller changed it
 * since; a `newVersion` is announced even if the one before was accepted too.
 * `deliveredId` is the message being handled.
 */
export async function settleRelease(
  tx: Tx,
  doc: AbiDocument,
  { before = doc, newVersion = false, deliveredId }: { before?: AbiDocument; newVersion?: boolean; deliveredId?: string } = {},
): Promise<Settled> {
  const heldId = await heldTransmissionId(doc, tx);
  if (!heldId) return NOTHING;

  const transmissions = await tx.cbpTransmission.findMany({
    where: { entityType: 'abi_document', entityId: doc.id },
    select: { id: true, status: true, createdAt: true, userDataTag: true },
  });
  const stored = await tx.cbpInboundMessage.findMany({
    where: { matchedEntityType: 'abi_document', matchedEntityId: doc.id, application: 'SX' },
    select: { id: true, parsed: true, receivedAt: true, part: true, userDataTag: true, transmissionId: true },
  });
  const answers: StoredAnswer[] = [];
  for (const m of stored) {
    const summary = m.parsed as unknown as ResponseSummary | null;
    if (!summary) continue;
    const about = m.userDataTag ? transmissions.find((t) => t.userDataTag === m.userDataTag)?.id ?? null : null;
    answers.push({ id: m.id, verdict: summary.verdict, about, receivedAt: m.receivedAt, part: m.part, summary, filedUnder: m.transmissionId });
  }
  const { answer, version, released } = releaseOnFile({
    versions: [heldId, ...(versionOf(doc)?.replaced ?? [])],
    pendingId: doc.pendingAction ? doc.lastTransmissionId : null, current: doc.cargoReleaseStatus, transmissions, answers,
  });

  let after = doc;
  const announce: Settled['announce'] = [];
  // CBP cancelled the entry: final, whatever release arrives or is handled late. What it released before is billed.
  if (answer && doc.cargoReleaseStatus !== 'CANCELLED') {
    if (answer.filedUnder !== version) await tx.cbpInboundMessage.update({ where: { id: answer.id }, data: { transmissionId: version } });
    const isNewsTo = (entry: AbiDocument) => isNews(entry, answer, answers.find((a) => a.id === entry.releaseAnswerId), answer.id === deliveredId);
    after = await writeRelease(tx, doc, answer, isNewsTo(doc));
    if (deriveEntryStatus({ ...after, pendingAction: null }) === 'REJECTED' && answer.verdict === 'REJECTED' && (newVersion || isNewsTo(before))) {
      announce.push(await announceRejected(tx, doc, answer.id, answer.summary, null));
    }
  }
  // Accepted with no release to wait for, but rejected or ended in a notice we handled first.
  const owed = released ?? (newVersion && !doc.releaseRequested ? heldId : null);
  if (acceptedInFull(after)) {
    if (newVersion || !acceptedInFull(before)) await oweAnnouncement(tx, heldId);
  } else if (owed && !(await tx.shipmentCharge.findUnique({ where: { abiDocumentId: doc.id }, select: { id: true } }))) {
    // CBP accepted it and rejected it since, before we could bill it.
    await oweAnnouncement(tx, owed);
  }
  return { announce, release: answer && { messageId: answer.id, transmissionId: version } };
}

type StoredAnswer = ReleaseAnswer & { summary: ResponseSummary; filedUnder: string | null };

/** Whether an answer says more than the entry already does. CBP repeating itself is not news. */
function isNews(entry: AbiDocument, answer: StoredAnswer, applied: StoredAnswer | undefined, delivered: boolean): boolean {
  if (applied) return applied.verdict !== answer.verdict || reasonOf(applied.summary) !== reasonOf(answer.summary);
  // Set before the answer itself was kept: the entry only says what the verdict was.
  if (entry.cargoReleaseStatus !== answer.verdict) return true;
  return answer.verdict === 'REJECTED' && delivered && entry.lastError !== reasonOf(answer.summary);
}

async function writeRelease(tx: Tx, doc: AbiDocument, answer: StoredAnswer, news: boolean): Promise<AbiDocument> {
  const lastError = errorAfterRelease(doc.lastError, answer, news);
  if (!news && lastError === doc.lastError) return doc;
  const next = entryStateOnReleaseVerdict(doc, answer.verdict as 'ACCEPTED' | 'REJECTED');
  return tx.abiDocument.update({
    where: { id: doc.id },
    // While a change is waiting the entry says so.
    data: { status: doc.pendingAction ? doc.status : next.status, cargoReleaseStatus: next.cargoReleaseStatus, releaseAnswerId: answer.id, lastError, respondedAt: new Date() },
  });
}

/** What the entry gives as CBP's reason: the latest of a refused change and a rejected release. */
function errorAfterRelease(lastError: string | null, answer: StoredAnswer, news: boolean): string | null {
  const refusal = refusalIn(lastError);
  if (answer.verdict === 'ACCEPTED') {
    // It answers the rejection of the same release, never why a change was refused.
    return refusal ?? (news && reasonIn(lastError) ? null : lastError);
  }
  if (!refusal) return news ? reasonOf(answer.summary) : lastError;
  const refusedAt = reasonIn(refusal)?.at;
  const isLater = refusedAt ? answer.receivedAt > new Date(refusedAt) : news;
  return isLater ? reasonOf(answer.summary, { refused: refusal }) : refusal;
}

const oweAnnouncement = (tx: Tx, id: string) => tx.cbpTransmission.updateMany({ where: { id }, data: { acceptanceOwed: true } });

/** One at a time per entry: the sweeper and an answer being handled can both get here. */
const announcing = new Map<string, Promise<void>>();
/** One that hangs must not keep the entry, or the sweeper, waiting for good. */
const TURN_MS = 30_000;

async function finishedOr(ms: number, work: Promise<void> | undefined): Promise<void> {
  if (!work) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work.catch(() => {}), new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

/** Announce and bill what CBP accepted, once no change is waiting. Safe to repeat. */
export async function announceOwed(docId: string): Promise<void> {
  const turn = finishedOr(TURN_MS, announcing.get(docId)).then(() => announceNow(docId));
  announcing.set(docId, turn);
  try {
    await turn;
  } finally {
    if (announcing.get(docId) === turn) announcing.delete(docId);
  }
}

async function announceNow(docId: string): Promise<void> {
  const owed = await prisma.cbpTransmission.findMany({ where: { entityType: 'abi_document', entityId: docId, acceptanceOwed: true }, select: { id: true, updatedAt: true } });
  if (owed.length === 0) return;
  const doc = await prisma.abiDocument.findUnique({ where: { id: docId } });
  // Another change is in flight: what the entry is shows once that settles.
  if (doc?.pendingAction) return;
  let news: string | null = null;
  if (doc) {
    // CBP can have cancelled, rejected or perhaps deleted it since, or taken a newer version.
    const held = doc.status === 'ACCEPTED' && !doc.onFileUncertain ? await heldTransmissionId(doc) : null;
    news = held && owed.some((t) => t.id === held) ? held : null;
    // Neither waits for the other; what fails stays owed, and the sweeper calls again.
    const told = !news || (await notifyEntryAccepted(doc, news).then(() => true, (err) => {
      logger.error({ err, abiDocumentId: doc.id }, '[CBP] Could not store the notice of an accepted entry; will retry');
      return false;
    }));
    // Priced by what was filed: shipmentBilling reads the entry's ISF link itself.
    const billed = (await billShipment({ abiDocumentId: doc.id }, doc.orgId)) !== false;
    if (!told || !billed) return;
  }
  // Marked again since we looked: that one is still to do.
  for (const { id, updatedAt } of owed) {
    const { count } = await prisma.cbpTransmission.updateMany({ where: { id, updatedAt, acceptanceOwed: true }, data: { acceptanceOwed: false } });
    // By whoever clears the mark, so it is sent once even when two servers or a retry got here.
    if (doc && id === news && count > 0) emitWebhook(doc.orgId, 'entry.accepted', { abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber });
  }
}

async function announceRejected(tx: Tx, doc: AbiDocument, sourceId: string, summary: ResponseSummary, refusedChange: string | null): Promise<() => void> {
  const change = refusedChange && (refusedChange === 'REPLACE' ? 'Replace' : 'Delete');
  const ref = doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  // CBP lists warnings next to the errors that caused the rejection.
  const causes = summary.conditions.filter((c) => c.blocking);
  const reasons = (causes.length > 0 ? causes : summary.conditions).map((c) => c.narrative).join('; ') || summary.narrative || 'see details';
  const publish = await notifyIn(tx, {
    kind: 'entry_rejected',
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title: change ? `Entry ${change} Rejected by CBP` : 'Entry Rejected by CBP',
    message: change
      ? `CBP rejected the ${change.toLowerCase()} of entry ${ref}: ${reasons}. ${endedByCbp(doc)
        ? 'CBP cancelled this entry, so it cannot be changed. File a new entry if the goods still need one.'
        : refusedChange === 'REPLACE'
        ? 'CBP may have deleted the version it accepted before. Fix the entry and send it again now, or check it in ACE.'
        : doc.onFileUncertain
          ? 'CBP may have deleted it already, when it rejected your last replacement. Check it in ACE.'
          : doc.entrySummaryStatus === 'REJECTED'
          ? 'The entry is still at CBP, which rejected it after accepting it. It needs a corrected replacement.'
          : 'The accepted entry stays on file at CBP, so the change is not in effect.'}`
      : `Entry ${ref} was rejected by CBP: ${reasons}.`,
    ...(refusedChange === 'REPLACE' && { severity: 'critical' as const }),
    linkUrl: `/abi-documents/${doc.id}`,
    metadata: { entryNumber: ref, entryType: doc.entryType, mbolNumber: doc.mbolNumber },
    abiDocumentId: doc.id,
    dedupeKey: `abi_${doc.id}_${sourceId}_rejected`,
  });
  return () => {
    publish();
    emitWebhook(doc.orgId, 'entry.rejected', {
      abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber,
      ...(refusedChange && { action: refusedChange, onFile: refusedChange === 'DELETE' && !doc.onFileUncertain && !endedByCbp(doc) ? true : null }),
    });
  };
}

/** Tell the org: CBP accepted everything asked of it. */
async function notifyEntryAccepted(
  doc: { id: string; orgId: string; entryNumber: string | null; entryType: string; mbolNumber: string | null },
  transmissionId: string,
): Promise<void> {
  const ref = doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  await notifyOrThrow({
    kind: 'entry_accepted',
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title: 'Entry Accepted by CBP',
    message: `Entry ${ref} has been accepted by CBP.`,
    linkUrl: `/abi-documents/${doc.id}`,
    metadata: { entryNumber: ref, entryType: doc.entryType, mbolNumber: doc.mbolNumber },
    abiDocumentId: doc.id,
    dedupeKey: `abi_${doc.id}_${transmissionId}_accepted`,
  });
}
