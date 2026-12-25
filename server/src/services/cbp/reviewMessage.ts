/**
 * Our staff settle a CBP message that matches no filing: they read it and
 * nothing is left to do with it. It leaves the unmatched list, and a send that
 * waits for an answer stops waiting for this one (unanswered.ts). The message
 * itself stays as it is; who settled it and why is in our own audit log.
 */
import { prisma } from '../../config/database.js';
import { UNMATCHED } from './failingMessages.js';

export async function reviewMessage(r: { id: string; reason: string; userId: string; ipAddress?: string; userAgent?: string }): Promise<'done' | 'not_found' | 'not_open'> {
  return prisma.$transaction(async (db) => {
    const { count } = await db.cbpInboundMessage.updateMany({ where: { ...UNMATCHED, id: r.id }, data: { reviewedAt: new Date() } });
    if (count === 0) return (await db.cbpInboundMessage.count({ where: { id: r.id } })) ? 'not_open' : 'not_found';
    await db.auditLog.create({
      // Without an organization: the customers' own audit pages must not show our notes.
      data: { orgId: null, userId: r.userId, action: 'cbp.message_reviewed', entityType: 'cbp_inbound_message', entityId: r.id, newValue: { reason: r.reason }, ipAddress: r.ipAddress ?? null, userAgent: r.userAgent ?? null },
    });
    return 'done';
  });
}
