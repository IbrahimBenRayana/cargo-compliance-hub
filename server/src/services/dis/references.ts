/**
 * Documents for a correction of the release (docs/specs/dis.md, "Correction
 * or cancellation of a release"). They go first, each under a reference of
 * ours, and the next replacement of the entry names them (ESF-41, Note 1).
 */
import type { Prisma } from '@prisma/client';
import { ANSWERED_AFTER_ALL } from '../cbp/airAmsVerdicts.js';
import { DIS_ENTITY } from './answers.js';

/** Never used for another document of the entry, as CBP wants: every submission has its own. */
export const referenceOf = (submissionId: string): string => `MCL${submissionId.replace(/-/g, '').slice(0, 17).toUpperCase()}`;

export interface CorrectionDocument { id: string; reference: string; label: string; /** CBP said it has it. */ confirmed: boolean }

/** Those the next correction names: at CBP, not turned down, not replaced, and not on a correction CBP took or may have. */
export async function correctionDocuments(db: Prisma.TransactionClient, entryId: string): Promise<CorrectionDocument[]> {
  const rows = await db.disSubmission.findMany({ where: { abiDocumentId: entryId, certTest: null }, orderBy: { createdAt: 'desc' } });
  if (!rows.some((r) => r.reference)) return [];
  const sends = await db.cbpTransmission.findMany({
    where: { OR: [{ entityType: DIS_ENTITY, entityId: { in: rows.map((r) => r.id) } }, { id: { in: rows.flatMap((r) => r.carriedBy ?? []) } }] },
    select: { id: true, entityId: true, status: true, lastError: true },
  });
  const sendOf = new Map(sends.map((s) => [s.entityId, s]));
  const statusOf = new Map(sends.map((s) => [s.id, s.status]));
  const there = rows.filter((r) => {
    const s = sendOf.get(r.id);
    return s && s.status !== 'FAILED' && (s.status !== 'NOT_RECEIVED' || s.lastError === ANSWERED_AFTER_ALL) && r.state !== 'REFUSED';
  });
  return there
    .filter((r, i) => there.findIndex((o) => o.disDocumentId === r.disDocumentId) === i)
    .filter((r) => r.reference && r.state !== 'REJECTED' && (!r.carriedBy || ['FAILED', 'REJECTED', 'NOT_RECEIVED'].includes(statusOf.get(r.carriedBy) ?? '')))
    .map((r) => ({ id: r.id, reference: r.reference!, label: r.label, confirmed: r.state !== 'WAITING' }))
    .reverse();
}
