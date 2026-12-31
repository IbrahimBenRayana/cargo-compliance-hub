import type { CbpTransmission, Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';

/** Whether a send was about something CBP already held: it says nothing about whether the record itself is there. */
export function isChange(tx: { application: string; action: string | null }): boolean {
  return ['FRC', 'FRX', 'WP'].includes(tx.application) || (['SF', 'AE', 'SE', 'QP'].includes(tx.application) && ['R', 'D'].includes(tx.action ?? ''));
}

/** Beside what the caller says about the application, not instead of it. */
const NO_QUERY: Prisma.CbpTransmissionWhereInput = { application: { not: 'FSQ' } };

/**
 * The send that a CBP message without our tag is about: the latest that can
 * have reached CBP. When the last filing is one our staff found CBP did not
 * have (NOT_RECEIVED), a message about the record shows that it did, so it is
 * that one, not an older filing CBP rejected. A change CBP did not receive is
 * passed over: the message is about the version before it. So is a status
 * query, which files nothing.
 */
export async function latestSend(where: Prisma.CbpTransmissionWhereInput, db: Prisma.TransactionClient = prisma): Promise<CbpTransmission | null> {
  const reached = { notIn: ['FAILED', 'NOT_RECEIVED'] };
  const latest = (status: Prisma.StringFilter | string, more: Prisma.CbpTransmissionWhereInput = {}) =>
    db.cbpTransmission.findFirst({ where: { ...where, ...more, status }, orderBy: { createdAt: 'desc' } });
  const missed = await latest('NOT_RECEIVED', { AND: NO_QUERY });
  if (missed && !isChange(missed) && !(await latest(reached, { createdAt: { gt: missed.createdAt }, AND: NO_QUERY }))) return missed;
  return (await latest(reached)) ?? latest('NOT_RECEIVED');
}
