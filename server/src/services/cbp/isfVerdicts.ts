/**
 * Apply CBP's verdict to a native ISF (native go-live 3.4; audit D5).
 *
 * The one place a CBP ISF outcome changes the filing: state (via
 * isfLifecycle), CBP's transaction number, rejection detail in CBP's own
 * words, history, notification + webhook, and billing. Exactly once: the
 * update claims the filing only while that transaction is still pending, so
 * a duplicate, late or stale response changes nothing and fires nothing. The
 * notices and the fact that it has to be billed are stored in that same
 * transaction, so a crash cannot lose them; stuckSends.ts bills what is left.
 * Only the first accepted ADD bills the shipment. A replace's edits reach the
 * filing only here, on acceptance; rejected ones move to rejectedChanges.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { notifyFilingAccepted, notifyFilingChangeRejected, notifyFilingDeletedAtCbp, notifyFilingRejected } from '../notifications.js';
import { billShipmentForFiling } from '../shipmentBilling.js';
import { recordScoreSnapshot, triggerForStatus } from '../compliance/scoreSnapshot.js';
import { isfEditsToRow, isfStateOnVerdict, type IsfEdits } from './isfLifecycle.js';
import type { ResponseSummary } from './responses.js';

export async function applyIsfVerdict(opts: {
  filingId: string;
  transmissionId: string;
  filerCode: string;
  summary: ResponseSummary;
}): Promise<void> {
  const { summary } = opts;
  if (summary.verdict !== 'ACCEPTED' && summary.verdict !== 'REJECTED') return;

  const filing = await prisma.filing.findUnique({ where: { id: opts.filingId } });
  if (!filing || !filing.pendingAction || filing.lastTransmissionId !== opts.transmissionId) return;

  const action = filing.pendingAction;
  const next = isfStateOnVerdict(filing, summary.verdict);
  const now = new Date();
  const accepted = summary.verdict === 'ACCEPTED';
  const rejectionReason = accepted
    ? null
    : JSON.stringify({
        summary: summary.narrative ?? 'Rejected by CBP',
        errors: summary.conditions.map((c) => ({ code: c.code, narrative: c.narrative, explanation: c.explanation, blocking: c.blocking })),
      });

  const edits = filing.pendingChanges as IsfEdits | null | undefined;
  const settledEdits = !edits ? {} : accepted
    ? { ...isfEditsToRow(edits, filing), pendingChanges: Prisma.DbNull, rejectedChanges: Prisma.DbNull }
    : { pendingChanges: Prisma.DbNull, rejectedChanges: edits as Prisma.InputJsonValue };

  const announce = await prisma.$transaction(async (tx) => {
    const claimed = await tx.filing.updateMany({
      where: { id: filing.id, pendingAction: action, lastTransmissionId: opts.transmissionId },
      data: {
        status: next.status,
        cbpState: next.cbpState,
        pendingAction: null,
        ...(action === 'ADD' && accepted && {
          cbpTransactionId: summary.keys.isfTransactionNumber ?? filing.cbpTransactionId,
          isfFilerCode: opts.filerCode,
          acceptedAt: now,
        }),
        ...(accepted && { rejectedAt: null, rejectionReason: null }),
        ...(!accepted && { rejectedAt: now, rejectionReason }),
        ...(action === 'REPLACE' && accepted && { amendedAt: now }),
        ...settledEdits,
        ...(action === 'DELETE' && accepted && { cancelledAt: now }),
      },
    });
    if (claimed.count === 0) return null;
    await tx.filingStatusHistory.create({
      data: {
        filingId: filing.id,
        status: next.status,
        message: `${action === 'ADD' ? 'ISF' : action === 'REPLACE' ? 'ISF replace' : 'ISF delete'} ${accepted ? 'accepted' : 'rejected'} by CBP` +
          (summary.keys.isfTransactionNumber ? ` (ISF Txn: ${summary.keys.isfTransactionNumber})` : '') +
          (!accepted && summary.conditions.length ? `: ${summary.conditions.map((c) => c.narrative).join('; ')}` : ''),
        ccResponse: { native: true, transmissionId: opts.transmissionId, summary } as never,
        changedById: filing.createdById,
      },
    });
    const bol = filing.houseBol || filing.masterBol || filing.id.slice(0, 8);
    if (accepted) {
      if (action === 'ADD') await tx.cbpTransmission.updateMany({ where: { id: opts.transmissionId }, data: { acceptanceOwed: true } });
      return action === 'DELETE'
        ? notifyFilingDeletedAtCbp(filing.orgId, filing.id, filing, tx)
        : notifyFilingAccepted(filing.orgId, filing.id, bol, tx);
    }
    const reason = summary.conditions.map((c) => c.narrative).join('; ') || summary.narrative;
    // A rejected replace or delete leaves the filing accepted, so it never
    // shows up as a rejection; the notification has to carry it.
    return action === 'ADD'
      ? notifyFilingRejected(filing.orgId, filing.id, bol, reason, tx)
      : notifyFilingChangeRejected(filing.orgId, filing.id, bol, action as 'REPLACE' | 'DELETE', reason, tx);
  });
  if (!announce) return;

  announce();
  await recordScoreSnapshot(filing.id, triggerForStatus(next.status));
  if (action === 'ADD' && accepted) await billOwedIsf(filing.id);
}

/** Bill an accepted ISF. Safe to repeat: a shipment is charged once, at the database. */
export async function billOwedIsf(filingId: string): Promise<void> {
  const filing = await prisma.filing.findUnique({ where: { id: filingId }, select: { orgId: true } });
  // Not recorded: it stays owed, and the sweeper calls again.
  if (filing && (await billShipmentForFiling(filingId, filing.orgId)) === false) return;
  await prisma.cbpTransmission.updateMany({ where: { entityType: 'filing', entityId: filingId, acceptanceOwed: true }, data: { acceptanceOwed: false } });
}
