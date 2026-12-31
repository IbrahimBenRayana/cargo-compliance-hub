/** What people call the filing an approval is about, and its page. */
import type { FilingApproval, Prisma } from '@prisma/client';
import { canonicaliseEntryNumber } from '../abiDocumentMapper.js';
import { isStale } from '../editRecord.js';

/** Said in every notice: an approver must see that it is a deletion, not a filing. */
export const WHAT: Record<string, { of: (label: string) => string; todo: string }> = {
  SEND: { of: (label) => label, todo: 'send it to CBP' },
  CORRECT: { of: (label) => `The correction of ${label}`, todo: 'send a correction to CBP' },
  CANCEL: { of: (label) => `The deletion of ${label}`, todo: 'delete it at CBP' },
  RELEASE: { of: (label) => `The release of ${label}`, todo: 'ask CBP to release the cargo' },
  EVENT: { of: (label) => `An event of ${label}`, todo: 'report an event to CBP' },
};

export interface About { label: string; linkUrl: string; /** The importer, where the filing names one. */ importer?: string | null }

/** By record id; a record that is gone is not in it. */
export async function recordsOf(db: Prisma.TransactionClient, rows: Array<{ entityType: string; entityId: string }>): Promise<Map<string, About>> {
  const ids = (type: string) => ({ id: { in: rows.filter((r) => r.entityType === type).map((r) => r.entityId) } });
  const has = (type: string) => rows.some((r) => r.entityType === type);
  const about = new Map<string, About>();
  if (has('filing')) {
    for (const f of await db.filing.findMany({ where: ids('filing'), select: { id: true, houseBol: true, masterBol: true, importerName: true } })) about.set(f.id, { label: `ISF ${f.houseBol ?? f.masterBol ?? ''}`.trim(), linkUrl: `/shipments/${f.id}`, importer: f.importerName });
  }
  if (has('abi_document')) {
    for (const d of await db.abiDocument.findMany({ where: ids('abi_document'), select: { id: true, entryNumber: true, iorName: true } })) about.set(d.id, { label: `Entry ${d.entryNumber ? canonicaliseEntryNumber(d.entryNumber) : ''}`.trim(), linkUrl: `/abi-documents/${d.id}`, importer: d.iorName });
  }
  const inbond = (i: { id: string; inbondNumber: string | null }): About => ({ label: `In-bond ${i.inbondNumber ?? ''}`.trim(), linkUrl: `/inbond/${i.id}` });
  if (has('inbond_filing')) {
    for (const i of await db.inbondFiling.findMany({ where: ids('inbond_filing'), select: { id: true, inbondNumber: true } })) about.set(i.id, inbond(i));
  }
  if (has('inbond_event')) {
    for (const e of await db.inbondEvent.findMany({ where: ids('inbond_event'), select: { id: true, filing: { select: { id: true, inbondNumber: true } } } })) about.set(e.id, inbond(e.filing));
  }
  if (has('air_house_waybill')) {
    for (const w of await db.airHouseWaybill.findMany({ where: ids('air_house_waybill'), select: { id: true, hawbNumber: true } })) about.set(w.id, { label: `Air waybill ${w.hawbNumber}`, linkUrl: `/air-manifest?bill=${w.id}` });
  }
  if (has('document')) {
    // Which entry it goes with is in what was asked for: a paper of an ISF can belong to more than one.
    const asked = await db.filingApproval.findMany({ where: { entityType: 'document', entityId: ids('document').id }, orderBy: { requestedAt: 'asc' }, select: { entityId: true, content: true } });
    const of = new Map(asked.map((a) => [a.entityId, a.content as { entryId: string; document: { name: string } }]));
    const entries = new Map((await db.abiDocument.findMany({ where: { id: { in: [...of.values()].map((c) => c.entryId) } }, select: { id: true, entryNumber: true, iorName: true } })).map((e) => [e.id, e]));
    for (const [id, { entryId, document }] of of) {
      const e = entries.get(entryId);
      if (e) about.set(id, { label: `Document (${document.name}) of entry ${e.entryNumber ? canonicaliseEntryNumber(e.entryNumber) : ''}`.trim(), linkUrl: `/abi-documents/${e.id}`, importer: e.iorName });
    }
  }
  return about;
}

/**
 * Whether somebody changed the record since: an approver reads the page, not
 * the copy in the request. Only for people; at the send the hash decides, which
 * also covers what changes by itself, such as a tariff.
 */
export async function changedSince(db: Prisma.TransactionClient, { entityType, entityId: id, action, content }: FilingApproval): Promise<boolean> {
  // A deletion is of what CBP holds, and an event is not edited.
  if (action === 'CANCEL' || action === 'EVENT') return false;
  const asked = content as { payload?: unknown; carrierDetail?: unknown; filing?: { version?: number } };
  // Both come from jsonb, which orders the keys.
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  switch (entityType) {
    case 'filing': return (await db.filing.findUnique({ where: { id }, select: { version: true } }))?.version !== asked.filing?.version;
    case 'abi_document': return !same((await db.abiDocument.findUnique({ where: { id }, select: { payload: true } }))?.payload, asked.payload);
    case 'inbond_filing': return !same((await db.inbondFiling.findUnique({ where: { id }, select: { payload: true } }))?.payload, asked.payload);
    case 'air_house_waybill': {
      const now = await db.airHouseWaybill.findUnique({ where: { id }, select: { payload: true, carrierDetail: true } });
      return !same(now?.payload, asked.payload) || !same(now?.carrierDetail, asked.carrierDetail);
    }
    case 'document': {
      const now = await db.document.findUnique({ where: { id }, select: { deletedAt: true, replacedAt: true } });
      return !now || !!now.deletedAt || !!now.replacedAt;
    }
    default: return false;
  }
}

/** Whether the page of the approver shows an older version than what is stored. A page that does not say is let through. */
export async function notWhatIsShown(db: Prisma.TransactionClient, { entityType, entityId: id, action }: Pick<FilingApproval, 'entityType' | 'entityId' | 'action'>, opened: unknown): Promise<boolean> {
  if (action === 'CANCEL' || action === 'EVENT') return false;
  const of = { where: { id }, select: { version: true, lastEditor: true } } as const;
  const now = entityType === 'filing' ? await db.filing.findUnique(of)
    : entityType === 'abi_document' ? await db.abiDocument.findUnique(of)
    : entityType === 'inbond_filing' ? await db.inbondFiling.findUnique(of)
    : entityType === 'air_house_waybill' ? await db.airHouseWaybill.findUnique(of)
    : null;
  return !!now && isStale(opened, now);
}
