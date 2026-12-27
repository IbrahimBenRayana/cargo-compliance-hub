/**
 * Deletes a draft that never went anywhere. Whatever was sent to CBP is kept,
 * also when it is a draft again: a send that failed, a rejected or cancelled
 * in-bond that was reopened. Its messages, history and charges hang on it.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { INBOND_EDITABLE_STATUSES } from './cbp/inbondLifecycle.js';

/** `gateway`: it left through CustomsCity, which has no row in cbp_transmissions. */
const KINDS = {
  filing: { table: 'filings', statuses: ['draft'], gateway: 'cc_filing_id IS NOT NULL OR submitted_at IS NOT NULL', action: 'filing.deleted' },
  abi_document: { table: 'abi_documents', statuses: ['DRAFT'], gateway: 'cc_document_id IS NOT NULL OR sent_at IS NOT NULL', action: 'abi_document.deleted' },
  inbond_filing: { table: 'inbond_filings', statuses: [...INBOND_EDITABLE_STATUSES], gateway: 'false', action: 'inbond.deleted' },
  air_house_waybill: { table: 'air_house_waybills', statuses: ['DRAFT'], gateway: 'false', action: 'air_hawb.deleted' },
} as const;

export type Deleted = 'deleted' | 'not_found' | 'not_a_draft' | 'was_sent';
export const WAS_SENT = { error: 'This was sent to CBP before, so it is kept for your records and cannot be deleted.', code: 'WAS_SENT' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function deleteDraft(
  kind: keyof typeof KINDS, id: string, by: { orgId: string; userId: string; ipAddress?: string; userAgent?: string },
): Promise<Deleted> {
  if (!UUID.test(id)) return 'not_found';
  const { table, statuses, gateway, action } = KINDS[kind];
  return prisma.$transaction(async (db) => {
    // A send claims this row first: whoever is second sees what the other did.
    const [row] = await db.$queryRaw<Array<{ status: string; left: boolean }>>`
      SELECT status, (last_transmission_id IS NOT NULL OR ${Prisma.raw(gateway)}) AS left
      FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid AND org_id = ${by.orgId}::uuid FOR UPDATE`;
    if (!row) return 'not_found';
    if (!(statuses as readonly string[]).includes(row.status)) return 'not_a_draft';
    if (row.left || (await db.cbpTransmission.count({ where: { entityType: kind, entityId: id } })) > 0) return 'was_sent';
    await db.$executeRaw`DELETE FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid`;
    await db.auditLog.create({
      data: { orgId: by.orgId, userId: by.userId, action, entityType: kind, entityId: id, ipAddress: by.ipAddress ?? null, userAgent: by.userAgent ?? null },
    });
    return 'deleted';
  });
}
