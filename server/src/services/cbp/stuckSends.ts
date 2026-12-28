/**
 * Sends interrupted by a crash, a restart or a lost database connection.
 *
 * A QUEUED row whose send never began is closed and its record goes back to
 * what it was, so it can be sent again. Every other QUEUED row may have
 * reached CBP: it becomes UNKNOWN and is never sent again automatically.
 * That includes rows from earlier versions, which never said when they began.
 *
 * It also announces and bills what CBP accepted when a crash interrupted that,
 * ends SENDING on air bills whose message left, and closes CBP lookups nobody is waiting for.
 */
import { Prisma, type AirHouseWaybill } from '@prisma/client';
import { stateOnSent, type HouseAction } from '../../abi-engine/airAms/status.js';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { AIR_ENTITY } from './airAmsVerdicts.js';
import { settleAirBill } from './nativeAirAms.js';
import { closeAbandonedQueries } from './nativeManifestQuery.js';
import { announceOwed } from './entryVerdicts.js';
import { billOwedIsf } from './isfVerdicts.js';
import { retryOwedUndos, settleUnsent, undoIsOwed } from './unsentRollback.js';

/** Well past the bridge's 30 second timeout, so a live send is never swept. */
export const STUCK_AFTER_MS = 2 * 60_000;

/** The error of a send that provably never began; the customer is told (unanswered.ts). */
export const SEND_INTERRUPTED = 'The send was interrupted before it left. Nothing was transmitted.';

export async function sweepStuckSends(now: Date = new Date()): Promise<{ returned: number; unknown: number }> {
  await retryOwedUndos();
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS);
  const rows = await prisma.cbpTransmission.findMany({
    where: { status: 'QUEUED', createdAt: { lt: cutoff } },
    select: { id: true, sendProtocol: true, sendStartedAt: true, entityType: true, entityId: true, orgId: true },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });

  let returned = 0;
  let unknown = 0;
  for (const row of rows) {
    if (undoIsOwed(row.id)) continue;
    try {
      if (row.sendProtocol === 2 && !row.sendStartedAt) {
        if (await settleUnsent(row.id, SEND_INTERRUPTED, 'sweeper')) {
          returned++;
          logger.warn({ transmissionId: row.id, entityType: row.entityType, entityId: row.entityId, orgId: row.orgId }, '[CBP] Interrupted send never left; its record can be sent again');
        }
        continue;
      }
      if (row.sendStartedAt && row.sendStartedAt >= cutoff) continue;
      const marked = await prisma.cbpTransmission.updateMany({
        where: { id: row.id, status: 'QUEUED' },
        data: { status: 'UNKNOWN', lastError: 'The send was interrupted. CBP may or may not have received it.' },
      });
      if (marked.count > 0) {
        unknown++;
        logger.error({ transmissionId: row.id, entityType: row.entityType, entityId: row.entityId, orgId: row.orgId }, '[CBP] Interrupted send may have reached CBP; outcome unknown');
      }
    } catch (err) {
      // One bad row must not keep the rest stuck.
      logger.error({ err, transmissionId: row.id }, '[CBP] Could not settle an interrupted send; will retry');
    }
  }

  const owed = await prisma.cbpTransmission.findMany({
    where: { acceptanceOwed: true, entityId: { not: null }, updatedAt: { lt: cutoff } },
    select: { entityType: true, entityId: true },
    orderBy: { updatedAt: 'desc' },
    take: 200,
  });
  const isfs = new Set(owed.filter((t) => t.entityType === 'filing').map((t) => t.entityId!));
  for (const entityId of new Set(owed.map((t) => t.entityId!))) {
    await (isfs.has(entityId) ? billOwedIsf(entityId) : announceOwed(entityId)).catch((err) => logger.error({ err, entityId }, '[CBP] An accepted filing is still not announced or billed; will retry'));
  }

  await settleSentAirBills(cutoff).catch((err) => logger.error({ err }, '[CBP] Could not settle air bills left sending; will retry'));
  await closeAbandonedQueries(cutoff).catch((err) => logger.error({ err }, '[CBP] Could not close abandoned manifest queries; will retry'));
  return { returned, unknown };
}

async function settleSentAirBills(cutoff: Date): Promise<void> {
  const bills = await prisma.airHouseWaybill.findMany({ where: { status: 'SENDING', updatedAt: { lt: cutoff } }, take: 200 });
  for (const bill of bills) {
    const last = bill.lastTransmissionId
      ? await prisma.cbpTransmission.findUnique({ where: { id: bill.lastTransmissionId }, select: { sendProtocol: true, status: true } })
      : null;
    if (last?.sendProtocol !== 2) await settleOldAirBill(bill);
    else if (last.status !== 'QUEUED') await settleAirBill(bill, bill.lastTransmissionId!);
  }
}

/**
 * A bill claimed before protocol 2: only its status was written, so it still
 * names the message before. The newest transmission says whether one left; a
 * rejection always ended SENDING, so a rejected one is not what it waits for.
 */
async function settleOldAirBill(bill: AirHouseWaybill): Promise<void> {
  const newest = await prisma.cbpTransmission.findFirst({
    where: { entityType: AIR_ENTITY, entityId: bill.id, application: { in: ['FRI', 'FRC', 'FRX'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (newest?.status === 'QUEUED') return; // not settled yet
  const left = newest && newest.id !== bill.lastTransmissionId && !['FAILED', 'REJECTED'].includes(newest.status) ? newest : null;
  await prisma.airHouseWaybill.updateMany({
    where: { id: bill.id, status: 'SENDING', lastTransmissionId: bill.lastTransmissionId },
    data: left
      ? { ...stateOnSent({ status: 'SENDING', aceRecord: bill.aceRecord, lastAction: null }, left.application as HouseAction), lastTransmissionId: left.id, lastErrors: Prisma.DbNull, wireText: null, sentAt: left.sentAt ?? left.createdAt }
      : { status: bill.aceRecord ? 'SENT' : 'DRAFT' }, // what it said before was not kept
  });
}
