/**
 * Undo a send that provably never left us.
 *
 * The transmission becomes FAILED and the record it was for goes back to what
 * it was, in one database transaction: a crash can never leave a failed send
 * with its filing still waiting for CBP. The record is only touched while it
 * still belongs to this transmission.
 *
 * CBP can answer the cargo release of the summary it already holds while a
 * change to that entry is being sent. That answer is kept, never put back.
 *
 * Two callers: the sender itself, which knows the bridge refused, and the
 * sweeper, which may only act on a row whose send never began.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { EntryChangedError, announceEntryAccepted, applyReleaseAsOf, isRefusedChange, releaseDuringUnsent } from './entryVerdicts.js';
import { deriveEntryStatus } from './entryLifecycle.js';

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
      kind: 'abi_document';
      status: string;
      lastTransmissionId: string | null;
      /** The transmission of the summary CBP holds; not the last one after a rejected change. */
      heldTransmissionId: string | null;
      entrySummaryStatus: string | null;
      cargoReleaseStatus: string | null;
      releaseRequested: boolean;
      lastError: string | null;
    };

const toDate = (iso: string | null) => (iso ? new Date(iso) : null);

type FollowUp = 'ACCEPTED' | 'RECHECK' | null;

/** Returns what is still owed, or null when nothing is (or the record had moved on). */
async function restore(tx: Prisma.TransactionClient, row: { id: string; entityId: string }, prior: PriorState): Promise<FollowUp> {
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
    return null;
  }

  // This update also locks the entry, so no answer can land between the read and the write below.
  const { count } = await tx.abiDocument.updateMany({
    where,
    data: { pendingAction: null, lastTransmissionId: prior.lastTransmissionId, entrySummaryStatus: prior.entrySummaryStatus, releaseRequested: prior.releaseRequested },
  });
  if (count === 0) {
    logMovedOn(row);
    return null;
  }
  const doc = await tx.abiDocument.findUniqueOrThrow({ where: { id: row.entityId } });
  // The claim cleared lastError, so a reason here is CBP's, from the same release answer.
  const released = prior.heldTransmissionId !== null && doc.cbpState === 'ON_FILE' && (doc.cargoReleaseStatus !== prior.cargoReleaseStatus || doc.lastError !== null);
  if (!released) {
    // Our send error stays on the transmission; here it would read as CBP's.
    await tx.abiDocument.update({ where: { id: doc.id }, data: { status: prior.status, cargoReleaseStatus: prior.cargoReleaseStatus, lastError: prior.lastError } });
    return prior.heldTransmissionId ? 'RECHECK' : null;
  }
  const status = deriveEntryStatus({ ...doc, status: prior.status });
  // An old release rejection is answered by the new verdict; any other earlier reason still stands.
  const lastError = doc.lastError ?? (prior.cargoReleaseStatus === 'REJECTED' && !isRefusedChange(prior.lastError) ? null : prior.lastError);
  await tx.abiDocument.update({ where: { id: doc.id }, data: { status, lastError } });
  // A rejection was announced when it landed; an acceptance waited for the change to settle.
  return status === 'ACCEPTED' && prior.status !== 'ACCEPTED' ? 'ACCEPTED' : 'RECHECK';
}

const logMovedOn = (row: { id: string; entityId: string }) =>
  logger.warn({ transmissionId: row.id, entityId: row.entityId }, '[CBP] Unsent transmission closed; its record had already moved on');

/** Returns false when the row had already moved on (CBP answered, or someone else settled it); nothing is changed then. */
export async function settleUnsent(id: string, lastError: string, by: 'sender' | 'sweeper'): Promise<boolean> {
  const settled = await prisma.$transaction(async (tx) => {
    const failed = await tx.cbpTransmission.updateMany({
      // The sender knows nothing left even when the sweeper has already called the outcome unknown.
      where: by === 'sender' ? { id, status: { in: ['QUEUED', 'UNKNOWN'] } } : { id, status: 'QUEUED', sendProtocol: 2, sendStartedAt: null },
      data: { status: 'FAILED', lastError },
    });
    if (failed.count === 0) return false;
    const row = await tx.cbpTransmission.findUniqueOrThrow({ where: { id }, select: { entityId: true, priorState: true } });
    if (row.priorState && row.entityId) {
      const undoFollowUp = await restore(tx, { id, entityId: row.entityId }, row.priorState as unknown as PriorState);
      if (undoFollowUp) await tx.cbpTransmission.update({ where: { id }, data: { undoFollowUp } });
    }
    return true;
  });
  // Now for the usual case; the sweeper repeats whatever is still marked as owed.
  if (settled) {
    await followUpUnsent(id, 'sender').catch((err) => logger.warn({ err, transmissionId: id }, '[CBP] Follow-up of an unsent change failed; the sweeper repeats it'));
  }
  return settled;
}

/**
 * What an undone entry change still owes: announcing an acceptance that landed
 * during it, then applying a release that was filed under it. The sender does
 * both at once; only the sweeper, minutes later, may call the second one done,
 * because a response could still have been on its way to being stored.
 */
export async function followUpUnsent(id: string, by: 'sender' | 'sweeper'): Promise<void> {
  const row = await prisma.cbpTransmission.findUniqueOrThrow({
    where: { id },
    select: { id: true, createdAt: true, environment: true, entityId: true, priorState: true, undoFollowUp: true },
  });
  const prior = row.priorState as unknown as PriorState | null;
  if (!row.undoFollowUp || prior?.kind !== 'abi_document' || !prior.heldTransmissionId || !row.entityId) return;
  const mark = (undoFollowUp: FollowUp) => prisma.cbpTransmission.update({ where: { id }, data: { undoFollowUp } });
  const readDoc = () => prisma.abiDocument.findUnique({ where: { id: row.entityId! } });

  if (row.undoFollowUp === 'ACCEPTED') {
    const doc = await readDoc();
    // Another change is in flight: what the entry is shows once that settles.
    if (doc?.pendingAction) return;
    // CBP can have cancelled or rejected it since.
    if (doc?.status === 'ACCEPTED') await announceEntryAccepted(doc, prior.heldTransmissionId);
    await mark('RECHECK');
  }

  const doc = await readDoc();
  const release = doc && await releaseDuringUnsent(doc, prior.heldTransmissionId, row);
  if (doc && release) {
    // Written first, so a crash between accepting and announcing still announces.
    if (release.verdict === 'ACCEPTED' && doc.status !== 'ACCEPTED') await mark('ACCEPTED');
    try {
      await applyReleaseAsOf(doc, prior.heldTransmissionId, release);
    } catch (err) {
      // Someone else settled the entry, and announced it; look again next time.
      // After any other error it may have been applied, so it stays owed.
      if (err instanceof EntryChangedError) await mark('RECHECK');
      throw err;
    }
  }
  await mark(by === 'sweeper' ? null : 'RECHECK');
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
