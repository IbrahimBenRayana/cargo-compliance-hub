/**
 * Our staff settle a CBP message that matches no filing: they read it and
 * nothing is left to do with it. It leaves the unmatched list, and a send that
 * waits for an answer stops waiting for this one (unanswered.ts). The message
 * itself stays as it is; who settled it and why is in our own audit log.
 *
 * The same for a message MQ cannot read. It stays on CBP's queue, so until then
 * every look at the queue finds something that could be the answer.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { UNMATCHED } from './failingMessages.js';

interface Review { id: string; reason: string; userId: string; ipAddress?: string; userAgent?: string }
type Outcome = 'done' | 'not_found' | 'not_open';

export const reviewMessage = (r: Review): Promise<Outcome> => review(r, 'cbp_inbound_message', async (db) => {
  const { count } = await db.cbpInboundMessage.updateMany({ where: { ...UNMATCHED, id: r.id }, data: { reviewedAt: new Date() } });
  return { count, exists: await db.cbpInboundMessage.count({ where: { id: r.id } }) };
});

export const reviewUnreadable = (r: Review): Promise<Outcome> => review(r, 'cbp_unreadable_message', async (db) => {
  const { count } = await db.cbpUnreadableMessage.updateMany({ where: { id: r.id, reviewedAt: null }, data: { reviewedAt: new Date() } });
  return { count, exists: await db.cbpUnreadableMessage.count({ where: { id: r.id } }) };
});

function review(r: Review, entityType: string, settle: (db: Prisma.TransactionClient) => Promise<{ count: number; exists: number }>): Promise<Outcome> {
  return prisma.$transaction(async (db) => {
    const { count, exists } = await settle(db);
    if (count === 0) return exists ? 'not_open' : 'not_found';
    await db.auditLog.create({
      // Without an organization: the customers' own audit pages must not show our notes.
      data: { orgId: null, userId: r.userId, action: 'cbp.message_reviewed', entityType, entityId: r.id, newValue: { reason: r.reason }, ipAddress: r.ipAddress ?? null, userAgent: r.userAgent ?? null },
    });
    return 'done';
  });
}
