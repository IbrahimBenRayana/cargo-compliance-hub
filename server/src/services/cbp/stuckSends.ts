/**
 * Sends interrupted by a crash, a restart or a lost database connection.
 *
 * A QUEUED row whose send never began is closed and its record goes back to
 * what it was, so it can be sent again. Every other QUEUED row may have
 * reached CBP: it becomes UNKNOWN and is never sent again automatically.
 * That includes rows from earlier versions, which never said when they began.
 *
 * It also finishes undoing entry changes that never left, for a cargo release
 * that landed while they were being sent (unsentRollback).
 */
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { followUpUnsent, retryOwedUndos, settleUnsent, undoIsOwed } from './unsentRollback.js';

/** Well past the bridge's 30 second timeout, so a live send is never swept. */
export const STUCK_AFTER_MS = 2 * 60_000;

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
        if (await settleUnsent(row.id, 'The send was interrupted before it left. Nothing was transmitted.', 'sweeper')) {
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

  const unsent = await prisma.cbpTransmission.findMany({
    where: { status: 'FAILED', undoFollowUp: { not: null }, updatedAt: { lt: cutoff } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });
  for (const { id } of unsent) {
    await followUpUnsent(id, 'sweeper').catch((err) => logger.error({ err, transmissionId: id }, '[CBP] Follow-up of an unsent change failed; will retry'));
  }
  return { returned, unknown };
}
