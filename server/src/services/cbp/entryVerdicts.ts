/**
 * Apply CBP's entry responses (native go-live 4.2; audit D5).
 *
 * AX settles the entry summary (only for the transmission still pending);
 * SX settles the certified cargo release, and only counts for a summary CBP
 * accepted. CBP answers the two separately and in no promised order, so an SX
 * for a summary still in flight waits on its stored inbound row until the AX:
 * accepted, it applies then; rejected, it is never applied. An SX for any
 * other summary is logged and ignored. The entry's status is derived from
 * both (entryLifecycle). Notification, webhook and billing fire only on the
 * transition into ACCEPTED or REJECTED, and billing is idempotent at the
 * database, so duplicate or late responses change nothing twice.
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
import { entryStateOnReleaseVerdict, entryStateOnSummaryVerdict } from './entryLifecycle.js';
import type { ResponseSummary } from './responses.js';
import type { PriorState } from './unsentRollback.js';

interface AcceptedEntryVersion { payload: Prisma.InputJsonValue; releaseRequested: boolean; transmissionId?: string }
type VerdictOpts = {
  docId: string;
  transmissionId: string;
  summary: ResponseSummary;
  /**
   * A stored response, applied later: the entry as it was before we looked for
   * newer ones. If it changed since, this response may be the old one: throw.
   */
  asOf?: AbiDocument;
};

/** Whether the summary CBP holds for this entry is the one this transmission sent. */
function holdsSummary(
  doc: { cbpState: string; pendingAction: string | null; lastTransmissionId: string | null; acceptedVersion: unknown },
  transmissionId: string,
): boolean {
  if (doc.cbpState !== 'ON_FILE') return false;
  const held = (doc.acceptedVersion as AcceptedEntryVersion | null)?.transmissionId;
  // Accepted before versions recorded their transmission: the latest settled one.
  return held ? held === transmissionId : doc.lastTransmissionId === transmissionId && !doc.pendingAction;
}

export async function applyEntryVerdict(opts: VerdictOpts): Promise<void> {
  const summaryAccepted = await settleVerdict(opts);
  // CBP may have answered the release first; it counts now the summary does.
  if (summaryAccepted) await applyStoredRelease(opts.docId, opts.transmissionId);
}

/** Apply CBP's latest stored release verdict for this transmission, if there is one. */
export async function applyStoredRelease(docId: string, transmissionId: string): Promise<void> {
  const stored = await prisma.cbpInboundMessage.findMany({
    where: { transmissionId, application: 'SX' },
    orderBy: { receivedAt: 'desc' },
    select: { parsed: true },
  });
  const latest = latestVerdict(stored);
  if (latest) await settleVerdict({ docId, transmissionId, summary: latest });
}

const latestVerdict = (newestFirst: Array<{ parsed: unknown }>) =>
  newestFirst.map((m) => m.parsed as ResponseSummary | null).find((s) => s?.verdict === 'ACCEPTED' || s?.verdict === 'REJECTED');

/**
 * A change that never left us may still have had a cargo release filed under
 * it: a release without our tag is matched to the newest transmission. It can
 * only be about the summary CBP holds, so it belongs there. The exception is a
 * rejection filed under a change made after CBP refused another one: it may be
 * about the refused one, so it does not undo a release CBP already accepted,
 * applied or still stored here.
 * Returns the newest release that counts, or null; throws while a release is
 * still being handled, because that one may be newer.
 * `doc` must have been read before calling.
 */
export async function releaseDuringUnsent(
  doc: AbiDocument,
  heldId: string,
  unsent: { createdAt: Date; environment: string },
): Promise<ResponseSummary | null> {
  const inHandling = await prisma.cbpInboundMessage.count({
    // One message that keeps failing must not hold this up for good.
    where: { application: 'SX', environment: unsent.environment, dispatchedAt: null, receivedAt: { gt: new Date(Date.now() - 3_600_000) } },
  });
  if (inHandling > 0) throw new Error('A cargo release is still being handled');
  const stored = await prisma.cbpInboundMessage.findMany({
    where: {
      matchedEntityId: doc.id, application: 'SX', dispatchedAt: { gte: unsent.createdAt },
      transmission: { OR: [{ id: heldId }, { status: 'FAILED' }] },
    },
    orderBy: { receivedAt: 'desc' },
    select: { parsed: true, transmissionId: true, transmission: { select: { priorState: true } } },
  });
  const accepted = doc.cargoReleaseStatus === 'ACCEPTED' || stored.some((m) => latestVerdict([m])?.verdict === 'ACCEPTED');
  const counts = (m: (typeof stored)[number]): boolean => {
    if (m.transmissionId === heldId || !accepted || latestVerdict([m])?.verdict === 'ACCEPTED') return true;
    // A change made after a refusal started from the refused transmission, not from the held one.
    const prior = m.transmission?.priorState as unknown as PriorState | null;
    return prior?.kind === 'abi_document' && prior.lastTransmissionId === prior.heldTransmissionId;
  };
  return latestVerdict(stored.filter(counts)) ?? null;
}

/** Whether an acceptance filed under a change that never left still has to be applied to this entry. */
export async function releaseAcceptanceOwed(docId: string): Promise<boolean> {
  const stored = await prisma.cbpInboundMessage.findMany({
    where: { matchedEntityId: docId, application: 'SX', transmission: { status: 'FAILED', undoFollowUp: { not: null } } },
    select: { parsed: true },
  });
  return stored.some((m) => latestVerdict([m])?.verdict === 'ACCEPTED');
}

/** Another answer or send got to the entry first; nothing was applied. */
export class EntryChangedError extends Error {}

/** Settle the held summary's release with a response found by releaseDuringUnsent. */
export async function applyReleaseAsOf(doc: AbiDocument, heldId: string, summary: ResponseSummary): Promise<void> {
  await settleVerdict({ docId: doc.id, transmissionId: heldId, summary, asOf: doc });
}

/**
 * The transmission an untagged release is about: the summary CBP holds, unless
 * a change is still in flight. Once that release is accepted, a rejection stays
 * on record with the refused change it was matched to: it may be about that one.
 */
export function releaseTransmissionId(
  doc: { cbpState: string; pendingAction: string | null; cargoReleaseStatus: string | null; acceptedVersion: unknown },
  matchedId: string,
  verdict: string,
): string {
  if (doc.cbpState !== 'ON_FILE' || doc.pendingAction) return matchedId;
  if (verdict !== 'ACCEPTED' && doc.cargoReleaseStatus === 'ACCEPTED') return matchedId;
  return (doc.acceptedVersion as AcceptedEntryVersion | null)?.transmissionId ?? matchedId;
}

/** Whether an entry's lastError is CBP refusing a change, not its release (see `refused` below). */
export function isRefusedChange(lastError: string | null): boolean {
  try {
    return Boolean((JSON.parse(lastError ?? 'null') as { action?: string } | null)?.action);
  } catch {
    return false; // plain text
  }
}

/** Returns true when this call put a newly accepted summary on file. */
async function settleVerdict(opts: VerdictOpts, retry = true): Promise<boolean> {
  const { summary } = opts;
  if (summary.verdict !== 'ACCEPTED' && summary.verdict !== 'REJECTED') return false;
  const isRelease = summary.application === 'SX';
  if (!isRelease && summary.application !== 'AX') return false;

  const doc = opts.asOf ?? await prisma.abiDocument.findUnique({ where: { id: opts.docId } });
  if (!doc) return false;
  // CBP cancelled the entry: final, whatever release arrives or is handled late.
  if (isRelease && doc.cargoReleaseStatus === 'CANCELLED') return false;
  // The entry page needs to know when it was a change that CBP refused, not the entry.
  const refused = !isRelease && (doc.pendingAction === 'REPLACE' || doc.pendingAction === 'DELETE') ? { action: doc.pendingAction } : {};
  const reason = summary.verdict === 'REJECTED'
    ? JSON.stringify({ summary: summary.narrative ?? 'Rejected by CBP', ...refused, errors: summary.conditions })
    : null;

  if (isRelease) {
    if (doc.pendingAction && doc.lastTransmissionId === opts.transmissionId) return false;
    if (!holdsSummary(doc, opts.transmissionId)) {
      logger.warn({ docId: doc.id, transmissionId: opts.transmissionId, verdict: summary.verdict }, '[CBP] Cargo release response for a summary CBP does not hold; ignored');
      return false;
    }
    if (doc.cargoReleaseStatus === summary.verdict && (!reason || doc.lastError === reason)) return false;
  } else if (doc.lastTransmissionId !== opts.transmissionId || !doc.pendingAction) {
    // The summary verdict only counts while that transaction is pending.
    return false;
  }

  const rejectedReplace = !isRelease && summary.verdict === 'REJECTED' && doc.pendingAction === 'REPLACE';
  const fallback = rejectedReplace ? (doc.acceptedVersion as unknown as AcceptedEntryVersion | null) : null;
  if (rejectedReplace && !fallback) {
    logger.warn({ docId: doc.id }, '[CBP] Rejected replace of an entry with no accepted version on record; its data was left as sent');
  }
  const acceptedSummary = !isRelease && summary.verdict === 'ACCEPTED' && doc.pendingAction !== 'DELETE';

  const settling = fallback ? { ...doc, releaseRequested: fallback.releaseRequested } : doc;
  const next = isRelease ? entryStateOnReleaseVerdict(doc, summary.verdict) : entryStateOnSummaryVerdict(settling, summary.verdict);

  const claimed = await prisma.abiDocument.updateMany({
    where: { id: doc.id, lastTransmissionId: doc.lastTransmissionId, pendingAction: doc.pendingAction, ...(isRelease && { cargoReleaseStatus: doc.cargoReleaseStatus }), ...(opts.asOf && { lastError: doc.lastError }) },
    data: {
      status: next.status,
      cargoReleaseStatus: next.cargoReleaseStatus,
      respondedAt: new Date(),
      ...(!isRelease && { cbpState: next.cbpState, pendingAction: next.pendingAction, entrySummaryStatus: next.entrySummaryStatus }),
      // An accepted summary settles whatever an unconfirmed send left here.
      // An accepted release answers the rejection of the same release.
      ...(reason ? { lastError: reason } : (!isRelease || (doc.cargoReleaseStatus === 'REJECTED' && !isRefusedChange(doc.lastError))) && { lastError: null }),
      ...(fallback && {
        payload: fallback.payload,
        ...extractDenormFromPayload(fallback.payload),
        releaseRequested: fallback.releaseRequested,
        // Resending what CBP holds carries no edits; keep the ones already saved.
        ...(!isDeepStrictEqual(doc.payload, fallback.payload) && { rejectedPayload: doc.payload as Prisma.InputJsonValue }),
      }),
      ...(acceptedSummary && {
        acceptedVersion: { payload: doc.payload, releaseRequested: doc.releaseRequested, transmissionId: opts.transmissionId } as Prisma.InputJsonValue,
        rejectedPayload: Prisma.DbNull,
      }),
    },
  });
  if (claimed.count === 0) {
    if (opts.asOf) throw new EntryChangedError('The entry changed while a stored release was being applied');
    // A release is not spent by losing the race: the row moved, so judge it again.
    return isRelease && retry ? settleVerdict(opts, false) : false;
  }

  const becameTerminal = next.status !== doc.status && (next.status === 'ACCEPTED' || next.status === 'REJECTED');
  const refusedChange = !isRelease && summary.verdict === 'REJECTED' && doc.pendingAction !== 'ADD'
    ? (doc.pendingAction === 'REPLACE' ? 'Replace' : 'Delete')
    : null;
  if (!becameTerminal && !refusedChange) return acceptedSummary;

  if (becameTerminal && next.status === 'ACCEPTED' && !refusedChange) {
    await announceEntryAccepted(doc, opts.transmissionId);
    return acceptedSummary;
  }

  const ref = doc.entryNumber || doc.mbolNumber || doc.id.slice(0, 8);
  // CBP lists warnings next to the errors that caused the rejection.
  const causes = summary.conditions.filter((c) => c.blocking);
  const reasons = (causes.length > 0 ? causes : summary.conditions).map((c) => c.narrative).join('; ') || summary.narrative || 'see details';
  await notify({
    kind: 'entry_rejected',
    audience: { orgId: doc.orgId, roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
    title: refusedChange ? `Entry ${refusedChange} Rejected by CBP` : 'Entry Rejected by CBP',
    message: refusedChange
      ? `CBP rejected the ${refusedChange.toLowerCase()} of entry ${ref}: ${reasons}. The accepted entry stays on file at CBP, so the change is not in effect.`
      : `Entry ${ref} was rejected by CBP: ${reasons}.`,
    linkUrl: `/abi-documents/${doc.id}`,
    metadata: { entryNumber: ref, entryType: doc.entryType, mbolNumber: doc.mbolNumber },
    abiDocumentId: doc.id,
    dedupeKey: `abi_${doc.id}_${opts.transmissionId}_rejected`,
  });
  emitWebhook(doc.orgId, 'entry.rejected', {
    abiDocumentId: doc.id, entryNumber: doc.entryNumber, entryType: doc.entryType, mbolNumber: doc.mbolNumber,
    ...(refusedChange && { action: doc.pendingAction, onFile: true }),
  });
  // A refused change can still leave the entry accepted for the first time (its release came first).
  if (becameTerminal && next.status === 'ACCEPTED') await billShipment({ abiDocumentId: doc.id }, doc.orgId);
  return acceptedSummary;
}

/** Tell the org and bill the shipment: CBP accepted everything asked of it. */
export async function announceEntryAccepted(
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
