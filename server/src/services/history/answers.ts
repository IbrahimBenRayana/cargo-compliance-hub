/**
 * CBP's answers in the history. The message itself is kept as it came
 * (cbp_inbound_messages); the history says that it was handled, for which
 * filing, and what the verdict was.
 */
import type { Prisma } from '@prisma/client';
import { record, systemActor } from './record.js';

export interface Answered {
  messageId: string;
  application: string | null;
  entityType: string;
  entityId: string;
  transmissionId: string | null;
  verdict?: string;
  /** What CBP wrote about the filing: a release, a hold. */
  says?: string[];
}

/** Nothing for what belongs to no company: a certification test, a currency rate. */
export async function recordAnswer(tx: Prisma.TransactionClient, { says, ...answer }: Answered): Promise<void> {
  const sent = answer.transmissionId ? await tx.cbpTransmission.findUnique({ where: { id: answer.transmissionId }, select: { application: true, action: true, entityType: true, entityId: true } }) : null;
  // An answer that came after all to a send we had given up is filed under the send; people look for it on the filing.
  const late = answer.entityType === 'cbp_transmission' && sent?.entityType && sent.entityId ? { entityType: sent.entityType, entityId: sent.entityId } : {};
  const { entityType, entityId, ...details } = { ...answer, ...late };
  const orgId = await ownerOf(tx, entityType, entityId);
  if (!orgId) return;
  await record(tx, systemActor(orgId), {
    action: 'cbp.answered', entityType, entityId,
    details: Object.fromEntries(Object.entries({ ...details, answerTo: sent && { application: sent.application, action: sent.action }, says: says?.length ? says.slice(0, 5).map((s) => s.slice(0, 200)) : null }).filter(([, v]) => v != null)) as Prisma.InputJsonObject,
  });
}

async function ownerOf(tx: Prisma.TransactionClient, entityType: string, id: string): Promise<string | null | undefined> {
  const [where, select] = [{ id }, { orgId: true }] as const;
  switch (entityType) {
    case 'filing': return (await tx.filing.findUnique({ where, select }))?.orgId;
    case 'abi_document': return (await tx.abiDocument.findUnique({ where, select }))?.orgId;
    case 'cargo_release': return (await tx.cargoRelease.findUnique({ where, select: { abiDocument: { select } } }))?.abiDocument.orgId;
    case 'inbond_filing': return (await tx.inbondFiling.findUnique({ where, select }))?.orgId;
    case 'inbond_event': return (await tx.inbondEvent.findUnique({ where, select: { filing: { select } } }))?.filing.orgId;
    case 'air_house_waybill': return (await tx.airHouseWaybill.findUnique({ where, select }))?.orgId;
    // Not a certification test.
    case 'dis_submission': return (await tx.disSubmission.findFirst({ where: { id, certTest: null }, select }))?.orgId;
    case 'manifest_query': return (await tx.manifestQuery.findUnique({ where, select }))?.orgId;
    default: return null;
  }
}
