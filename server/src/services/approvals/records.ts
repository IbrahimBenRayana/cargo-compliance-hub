/** What people call the filing an approval is about, and its page. */
import type { Prisma } from '@prisma/client';

/** Said in every notice: an approver must see that it is a deletion, not a filing. */
export const WHAT: Record<string, { of: (label: string) => string; todo: string }> = {
  SEND: { of: (label) => label, todo: 'send it to CBP' },
  CORRECT: { of: (label) => `The correction of ${label}`, todo: 'send a correction to CBP' },
  CANCEL: { of: (label) => `The deletion of ${label}`, todo: 'delete it at CBP' },
  RELEASE: { of: (label) => `The release of ${label}`, todo: 'ask CBP to release the cargo' },
  EVENT: { of: (label) => `An event of ${label}`, todo: 'report an event to CBP' },
};

export interface About { label: string; linkUrl: string }

/** By record id; a record that is gone is not in it. */
export async function recordsOf(db: Prisma.TransactionClient, rows: Array<{ entityType: string; entityId: string }>): Promise<Map<string, About>> {
  const ids = (type: string) => ({ id: { in: rows.filter((r) => r.entityType === type).map((r) => r.entityId) } });
  const has = (type: string) => rows.some((r) => r.entityType === type);
  const about = new Map<string, About>();
  if (has('filing')) {
    for (const f of await db.filing.findMany({ where: ids('filing'), select: { id: true, houseBol: true, masterBol: true } })) about.set(f.id, { label: `ISF ${f.houseBol ?? f.masterBol ?? ''}`.trim(), linkUrl: `/shipments/${f.id}` });
  }
  if (has('abi_document')) {
    for (const d of await db.abiDocument.findMany({ where: ids('abi_document'), select: { id: true, entryNumber: true } })) about.set(d.id, { label: `Entry ${d.entryNumber ?? ''}`.trim(), linkUrl: `/abi-documents/${d.id}` });
  }
  const inbond = (i: { id: string; inbondNumber: string | null }): About => ({ label: `In-bond ${i.inbondNumber ?? ''}`.trim(), linkUrl: `/inbond/${i.id}` });
  if (has('inbond_filing')) {
    for (const i of await db.inbondFiling.findMany({ where: ids('inbond_filing'), select: { id: true, inbondNumber: true } })) about.set(i.id, inbond(i));
  }
  if (has('inbond_event')) {
    for (const e of await db.inbondEvent.findMany({ where: ids('inbond_event'), select: { id: true, filing: { select: { id: true, inbondNumber: true } } } })) about.set(e.id, inbond(e.filing));
  }
  if (has('air_house_waybill')) {
    for (const w of await db.airHouseWaybill.findMany({ where: ids('air_house_waybill'), select: { id: true, hawbNumber: true } })) about.set(w.id, { label: `Air waybill ${w.hawbNumber}`, linkUrl: '/air-manifest' });
  }
  return about;
}
