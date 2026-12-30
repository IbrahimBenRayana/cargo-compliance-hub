/**
 * Deletes a draft that never went anywhere. Whatever was sent to CBP is kept,
 * also when it is a draft again: a send that failed, a rejected or cancelled
 * in-bond that was reopened. Its messages, history and charges hang on it. An
 * ISF is also kept when an entry made from it was sent: it holds the documents.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { INBOND_EDITABLE_STATUSES } from './cbp/inbondLifecycle.js';

/** `gateway`: it left through CustomsCity, which has no row in cbp_transmissions but usually one in submission_logs. */
const KINDS = {
  filing: { table: 'filings', statuses: ['draft'], gateway: 'cc_filing_id IS NOT NULL OR submitted_at IS NOT NULL', action: 'filing.deleted' },
  abi_document: { table: 'abi_documents', statuses: ['DRAFT'], gateway: 'cc_document_id IS NOT NULL OR sent_at IS NOT NULL', action: 'abi_document.deleted' },
  inbond_filing: { table: 'inbond_filings', statuses: [...INBOND_EDITABLE_STATUSES], gateway: 'false', action: 'inbond.deleted' },
  air_house_waybill: { table: 'air_house_waybills', statuses: ['DRAFT'], gateway: 'false', action: 'air_hawb.deleted' },
} as const;

export type Deleted = 'deleted' | 'not_found' | 'not_a_draft' | 'was_sent' | 'entry_was_sent';
export const WAS_SENT = { error: 'This was sent to CBP before, so it is kept for your records and cannot be deleted.', code: 'WAS_SENT' };
export const ENTRY_WAS_SENT = { error: 'An entry made from this ISF was sent to CBP. The ISF holds its documents, so it is kept for your records and cannot be deleted.', code: 'ENTRY_WAS_SENT' };

/** The CustomsCity calls that hand a filing over; the log also holds lookups and status checks. */
const SUBMISSIONS = ['/api/documents', '/api/send', '/api/abi/'];

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function deleteDraft(
  kind: keyof typeof KINDS, id: string, by: { orgId: string; userId: string; ipAddress?: string; userAgent?: string },
): Promise<Deleted> {
  if (!UUID.test(id)) return 'not_found';
  const { table, statuses, gateway, action } = KINDS[kind];
  return prisma.$transaction(async (db) => {
    // A send writes to this row, or a row that points to it, before anything leaves: whoever is second sees what the other did.
    const [row] = await db.$queryRaw<Array<{ status: string; left: boolean }>>`
      SELECT status, (last_transmission_id IS NOT NULL OR ${Prisma.raw(gateway)}) AS left
      FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid AND org_id = ${by.orgId}::uuid FOR UPDATE`;
    if (!row) return 'not_found';
    if (!(statuses as readonly string[]).includes(row.status)) return 'not_a_draft';
    if (row.left || (await db.cbpTransmission.count({ where: { entityType: kind, entityId: id } })) > 0) return 'was_sent';
    // Asked after the row is ours: a release only locks its entry, so the query that waited for it would not see it.
    if (kind === 'abi_document' && await db.cargoRelease.count({ where: { abiDocumentId: id } })) return 'was_sent';
    if (await db.submissionLog.count({
      where: { method: 'POST', AND: [{ OR: [{ filingId: id }, { correlationId: id }] }, { OR: SUBMISSIONS.map((url) => ({ url: { startsWith: url } })) }] },
    })) return 'was_sent';
    if (kind === 'filing') {
      const entries = await db.$queryRaw<Array<{ id: string; left: boolean }>>`
        SELECT id, (last_transmission_id IS NOT NULL OR ${Prisma.raw(KINDS.abi_document.gateway)}) AS left
        FROM abi_documents WHERE filing_id = ${id}::uuid FOR UPDATE`;
      if (entries.some((e) => e.left) || await db.cargoRelease.count({ where: { abiDocumentId: { in: entries.map((e) => e.id) } } })) return 'entry_was_sent';
    }
    await db.$executeRaw`DELETE FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid`;
    await db.auditLog.create({
      data: { orgId: by.orgId, userId: by.userId, action, entityType: kind, entityId: id, ipAddress: by.ipAddress ?? null, userAgent: by.userAgent ?? null },
    });
    return 'deleted';
  });
}
