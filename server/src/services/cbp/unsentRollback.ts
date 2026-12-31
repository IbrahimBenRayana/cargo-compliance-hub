/**
 * Undo a send that provably never left us.
 *
 * The transmission becomes FAILED and the record it was for goes back to what
 * it was, in one database transaction: a crash can never leave a failed send
 * with its filing still waiting for CBP. The record is only touched while it
 * still belongs to this transmission.
 *
 * CBP can answer the cargo release of the summary it already holds while a
 * change to that entry is being sent. The entry goes back to what it was, and
 * the stored answers are then applied to that in the same transaction.
 *
 * Two callers: the sender itself, which knows the bridge refused, and the
 * sweeper, which may only act on a row whose send never began. Our staff use
 * the same undo for a send CBP turns out not to have (resolveSend.ts).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { giveBack } from '../approvals/gate.js';
import { record, systemActor } from '../history/record.js';
import { deriveEntryStatus } from './entryLifecycle.js';
import { afterSettling, settleRelease } from './entryVerdicts.js';

/** What to write back, stored on the transmission when the record is claimed. Dates are ISO strings (JSON). */
export type PriorState =
  | {
      kind: 'filing';
      status: string;
      lastTransmissionId: string | null;
      submittedAt: string | null;
      rejectedAt: string | null;
      rejectionReason: string | null;
      dropPendingChanges: boolean;
    }
  | {
      kind: 'inbond';
      filingId: string;
      status: string;
      lastTransmissionId: string | null;
      filerCode: string | null;
      submittedAt: string | null;
      rejectedAt: string | null;
      rejectionReason: string | null;
      /** The event this send was for; the transmission's entity is then the event, not the in-bond. */
      event: { id: string; status: string; transmissionId: string | null; rejectionReason: string | null; respondedAt: string | null } | null;
    }
  | {
      kind: 'air_house_waybill';
      status: string;
      lastTransmissionId: string | null;
      aceRecord: boolean;
      lastAction: string | null;
      lastErrors: Prisma.JsonValue;
      wireText: string | null;
      sentAt: string | null;
    }
  | {
      kind: 'abi_document';
      status: string;
      lastTransmissionId: string | null;
      /** The transmission of the summary CBP holds; not the last one after a rejected change. */
      heldTransmissionId: string | null;
      entrySummaryStatus: string | null;
      cargoReleaseStatus: string | null;
      releaseAnswerId: string | null;
      releaseRequested: boolean;
      lastError: string | null;
    }
  | {
      /** A release sent before its summary. NOT_SENT when there was none: its row stays, and counts for nothing. */
      kind: 'cargo_release';
      status: string;
      entryNumber: string;
      lastTransmissionId: string | null;
      lastError: string | null;
      givenUpAt: string | null;
    }
  /** A document of an entry: its row is about this one message, so there is nothing to put back. */
  | { kind: 'dis_submission' };

const toDate = (iso: string | null) => (iso ? new Date(iso) : null);

export interface Restored {
  /** False when the record no longer belongs to this transmission; it is left alone then. */
  restored: boolean;
  /** What to do once the transaction is committed, if anything. */
  after: (() => Promise<void>) | null;
}

export async function restore(tx: Prisma.TransactionClient, row: { id: string; entityId: string }, prior: PriorState): Promise<Restored> {
  const where = { id: row.entityId, lastTransmissionId: row.id, pendingAction: { not: null } };
  // lastTransmissionId: CBP never saw this one; its responses still belong to the previous.
  if (prior.kind === 'filing') {
    const { count } = await tx.filing.updateMany({
      where,
      data: {
        status: prior.status,
        pendingAction: null,
        lastTransmissionId: prior.lastTransmissionId,
        submittedAt: toDate(prior.submittedAt),
        rejectedAt: toDate(prior.rejectedAt),
        rejectionReason: prior.rejectionReason,
        ...(prior.dropPendingChanges && { pendingChanges: Prisma.DbNull }),
      },
    });
    if (count === 0) logMovedOn(row);
    return { restored: count > 0, after: null };
  }

  if (prior.kind === 'inbond') {
    const { count } = await tx.inbondFiling.updateMany({
      where: { ...where, id: prior.filingId },
      data: {
        status: prior.status,
        pendingAction: null,
        lastTransmissionId: prior.lastTransmissionId,
        filerCode: prior.filerCode,
        submittedAt: toDate(prior.submittedAt),
        rejectedAt: toDate(prior.rejectedAt),
        rejectionReason: prior.rejectionReason,
      },
    });
    if (count === 0) logMovedOn(row);
    if (count > 0 && prior.event) {
      const { id, status, transmissionId, rejectionReason, respondedAt } = prior.event;
      await tx.inbondEvent.updateMany({
        where: { id, transmissionId: row.id },
        data: { status, transmissionId, rejectionReason, respondedAt: toDate(respondedAt) },
      });
    }
    return { restored: count > 0, after: null };
  }

  if (prior.kind === 'air_house_waybill') {
    const { count } = await tx.airHouseWaybill.updateMany({
      // Not only SENDING: the sweeper may have taken the message for sent first. CBP's answers set other statuses.
      where: { id: row.entityId, lastTransmissionId: row.id, status: { in: ['SENDING', 'SENT', 'CANCEL_SENT'] } },
      data: {
        status: prior.status,
        lastTransmissionId: prior.lastTransmissionId,
        aceRecord: prior.aceRecord,
        lastAction: prior.lastAction,
        lastErrors: prior.lastErrors ?? Prisma.DbNull,
        wireText: prior.wireText,
        sentAt: toDate(prior.sentAt),
      },
    });
    if (count === 0) logMovedOn(row);
    return { restored: count > 0, after: null };
  }

  if (prior.kind === 'cargo_release') {
    // The entry's row first, as every send and answer does.
    await tx.$queryRaw`SELECT id FROM abi_documents WHERE id = (SELECT abi_document_id FROM cargo_releases WHERE id = ${row.entityId}::uuid) FOR UPDATE`;
    const { count } = await tx.cargoRelease.updateMany({
      where,
      data: {
        status: prior.status, pendingAction: null, entryNumber: prior.entryNumber,
        lastTransmissionId: prior.lastTransmissionId, lastError: prior.lastError, givenUpAt: toDate(prior.givenUpAt),
      },
    });
    if (count === 0) logMovedOn(row);
    return { restored: count > 0, after: null };
  }

  if (prior.kind === 'dis_submission') return { restored: true, after: null };

  // This update also locks the entry, so no answer can land between the read and the write below.
  const { count } = await tx.abiDocument.updateMany({
    where,
    data: { pendingAction: null, lastTransmissionId: prior.lastTransmissionId, releaseRequested: prior.releaseRequested },
  });
  if (count === 0) {
    logMovedOn(row);
    return { restored: false, after: null };
  }
  const doc = await tx.abiDocument.findUniqueOrThrow({ where: { id: row.entityId } });
  // Sending a change leaves the summary's status alone, so a new one is CBP's: it rejected or ended the summary meanwhile.
  const revoked = doc.cbpState === 'ON_FILE' && doc.entrySummaryStatus !== prior.entrySummaryStatus;
  const restored = await tx.abiDocument.update({
    where: { id: doc.id },
    data: {
      status: revoked ? deriveEntryStatus({ ...doc, cargoReleaseStatus: prior.cargoReleaseStatus }) : prior.status,
      ...(!revoked && { entrySummaryStatus: prior.entrySummaryStatus }),
      // CBP cancelling the entry clears pendingAction, so it never gets here.
      cargoReleaseStatus: prior.cargoReleaseStatus,
      releaseAnswerId: prior.releaseAnswerId,
      // Our send error stays on the transmission; here it would read as CBP's.
      lastError: prior.lastError,
    },
  });
  const settled = await settleRelease(tx, restored, { before: doc });
  return { restored: true, after: () => afterSettling(doc.id, settled) };
}

const logMovedOn = (row: { id: string; entityId: string }) =>
  logger.warn({ transmissionId: row.id, entityId: row.entityId }, '[CBP] Unsent transmission closed; its record had already moved on');

/** Returns false when the row had already moved on (CBP answered, or someone else settled it); nothing is changed then. */
export async function settleUnsent(id: string, lastError: string, by: 'sender' | 'sweeper'): Promise<boolean> {
  let after: (() => Promise<void>) | null = null;
  const settled = await prisma.$transaction(async (tx) => {
    const failed = await tx.cbpTransmission.updateMany({
      // The sender knows nothing left even when the sweeper has already called the outcome unknown.
      where: by === 'sender' ? { id, status: { in: ['QUEUED', 'UNKNOWN'] } } : { id, status: 'QUEUED', sendProtocol: 2, sendStartedAt: null },
      data: { status: 'FAILED', lastError },
    });
    if (failed.count === 0) return false;
    const row = await tx.cbpTransmission.findUniqueOrThrow({ where: { id }, select: { orgId: true, entityType: true, entityId: true, priorState: true, approvalId: true } });
    if (row.approvalId) await giveBack(tx, row.approvalId);
    if (row.priorState && row.entityId) ({ after } = await restore(tx, { id, entityId: row.entityId }, row.priorState as unknown as PriorState));
    // The history says that this send was started.
    if (row.priorState && row.orgId && row.entityType && row.entityId) await record(tx, systemActor(row.orgId), { action: 'cbp.not_sent', entityType: row.entityType, entityId: row.entityId, details: { transmissionId: id } });
    return true;
  });
  // The undo is done either way; the sweeper repeats an announcement that fails here.
  await (after as (() => Promise<void>) | null)?.().catch((err) => logger.warn({ err, transmissionId: id }, '[CBP] Could not announce a release that landed during an unsent change; the sweeper repeats it'));
  return settled;
}

/** Sends this process knows never left but could not undo yet. Lost if it dies; the rows are then called unknown. */
const owedUndos = new Map<string, string>();

/** Known never to have left, so nobody may call it unknown. */
export const undoIsOwed = (id: string): boolean => owedUndos.has(id);

/**
 * For the sender: nothing left. Returns UNKNOWN only when CBP's own answer got
 * there first, so it did leave after all.
 */
export async function undoUnsent(id: string, lastError: string): Promise<'FAILED' | 'UNKNOWN'> {
  owedUndos.set(id, lastError);
  try {
    return await withRetry(() => tryUndo(id, lastError));
  } catch (err) {
    logger.error({ err, transmissionId: id }, '[CBP] Nothing was sent, but the record could not be put back yet; will retry');
    return 'FAILED';
  }
}

async function tryUndo(id: string, lastError: string): Promise<'FAILED' | 'UNKNOWN'> {
  let outcome: 'FAILED' | 'UNKNOWN' = 'FAILED';
  if (!(await settleUnsent(id, lastError, 'sender'))) {
    // Already settled: by the sweeper, or by our own attempt whose reply was lost.
    const row = await prisma.cbpTransmission.findUnique({ where: { id }, select: { status: true } });
    if (row?.status !== 'FAILED') outcome = 'UNKNOWN';
  }
  owedUndos.delete(id);
  return outcome;
}

/** The sweeper's first step, before it calls any interrupted send unknown. */
export async function retryOwedUndos(): Promise<void> {
  for (const [id, lastError] of [...owedUndos]) {
    await tryUndo(id, lastError).catch((err) => logger.error({ err, transmissionId: id }, '[CBP] Record of an unsent transmission still not put back; will retry'));
  }
}

/** A brief database problem right after a send must not decide what the record says. */
export async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (const waitMs of [200, 1000]) {
    try {
      return await run();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return run();
}
