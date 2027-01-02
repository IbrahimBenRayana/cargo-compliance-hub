/**
 * Documents for a correction of the release (docs/specs/dis.md, "Correction
 * or cancellation of a release"). They go first, each under a reference of
 * ours, and the next replacement of the entry names them (ESF-41, Note 1).
 */
import type { Prisma } from '@prisma/client';
import type { ResponseSummary } from '../cbp/responses.js';
import { DIS_ENTITY, reachedCbp } from './answers.js';

/** Never used for another document of the entry, as CBP wants: every submission has its own. */
export const referenceOf = (submissionId: string): string => `MCL${submissionId.replace(/-/g, '').slice(0, 17).toUpperCase()}`;

export interface CorrectionDocument { id: string; reference: string; label: string; /** CBP said it has it. */ confirmed: boolean }

const NOT_SENT = ['FAILED', 'NOT_RECEIVED'];

/**
 * The corrections CBP turned down, of these transmissions: the summary (AX,
 * the transmission's own status), its release part (SX), or the request later
 * (SO 86, about the last correction sent before it).
 */
async function turnedDown(db: Prisma.TransactionClient, entryId: string, carriers: Array<{ id: string; status: string }>): Promise<Set<string>> {
  const out = new Set(carriers.filter((c) => c.status === 'REJECTED').map((c) => c.id));
  if (carriers.length === out.size) return out;
  const [sends, answers] = [
    await db.cbpTransmission.findMany({ where: { entityType: 'abi_document', entityId: entryId, application: 'AE', status: { notIn: NOT_SENT } }, orderBy: { createdAt: 'desc' }, select: { id: true, createdAt: true } }),
    await db.cbpInboundMessage.findMany({
      where: { application: { in: ['AX', 'SX', 'SO'] }, transmission: { entityType: 'abi_document', entityId: entryId } },
      orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }], select: { application: true, transmissionId: true, receivedAt: true, parsed: true },
    }),
  ];
  for (const { id } of carriers) {
    const last = (application: string) => answers.filter((a) => a.application?.trim() === application && a.transmissionId === id).map((a) => (a.parsed as ResponseSummary | null)?.verdict).filter((v) => v && v !== 'INFO').at(-1);
    const refused = answers.some((a) => a.application?.trim() === 'SO' && (a.parsed as ResponseSummary | null)?.notices?.some((n) => n.code === '86') && sends.find((s) => s.createdAt < a.receivedAt)?.id === id);
    if (last('AX') === 'REJECTED' || last('SX') === 'REJECTED' || refused) out.add(id);
  }
  return out;
}

/**
 * `next`: those the next correction names: at CBP, not turned down, not
 * replaced, and not on a correction CBP took or may have. `passOn`: those and
 * the rejected ones, whose better copy the next correction names. `named`:
 * those a correction that left has named. Only what was sent under this number.
 */
export async function correctionDocuments(db: Prisma.TransactionClient, entryId: string, entryNumber: string): Promise<{ next: CorrectionDocument[]; passOn: Set<string>; named: Set<string> }> {
  const rows = await db.disSubmission.findMany({ where: { abiDocumentId: entryId, certTest: null }, orderBy: { createdAt: 'desc' } });
  if (!rows.some((r) => r.reference)) return { next: [], passOn: new Set(), named: new Set() };
  const sends = await db.cbpTransmission.findMany({
    where: { OR: [{ entityType: DIS_ENTITY, entityId: { in: rows.map((r) => r.id) } }, { id: { in: rows.flatMap((r) => r.carriedBy ?? []) } }] },
    select: { id: true, entityType: true, entityId: true, entryNumber: true, status: true, lastError: true, createdAt: true },
  });
  const sendOf = new Map(sends.filter((s) => s.entityType === DIS_ENTITY).map((s) => [s.entityId, s]));
  const left = new Map(sends.filter((s) => s.entityType !== DIS_ENTITY && reachedCbp(s)).map((s) => [s.id, s]));
  const refused = await turnedDown(db, entryId, [...left.values()]);
  const there = rows.filter((r) => {
    const s = sendOf.get(r.id);
    return s && reachedCbp(s) && s.entryNumber === entryNumber && r.state !== 'REFUSED';
  });
  const waits = there
    .filter((r, i) => there.findIndex((o) => o.disDocumentId === r.disDocumentId) === i)
    .filter((r) => r.reference && (!r.carriedBy || !left.has(r.carriedBy) || refused.has(r.carriedBy)));
  const next = waits
    .filter((r) => r.state !== 'REJECTED')
    .map((r) => ({ id: r.id, reference: r.reference!, label: r.label, confirmed: r.state !== 'WAITING' }))
    .reverse();
  // One that took the place of a named document keeps that one's correction, which did not name it itself.
  const naming = (r: { carriedBy: string | null; createdAt: Date }) => { const c = r.carriedBy && left.get(r.carriedBy); return !!c && c.createdAt > r.createdAt; };
  return { next, passOn: new Set(waits.map((r) => r.id)), named: new Set(rows.filter(naming).map((r) => r.id)) };
}
