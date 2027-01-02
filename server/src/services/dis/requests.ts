/**
 * What CBP asked documents for, from its notices about an entry
 * (docs/specs/dis.md, "How CBP asks"): the summary status (UC) types 1 and 2,
 * and the release status (SO) codes 84, 85 and 96. Read from CBP's messages
 * each time, so there is no second record of them that could be wrong.
 */
import { createHash } from 'node:crypto';
import { DIS_LABELS, disLabel } from '../../abi-engine/dis/index.js';
import type { Prisma } from '@prisma/client';
import { cbpDate, type ResponseSummary, type StatusNotice } from '../cbp/responses.js';

/** `label`: what CBP wants, when the notice itself says so. */
const ASKS: Record<string, { what: string; label?: string }> = {
  'UC-1': { what: 'the invoices', label: 'COMMERCIAL_INVOICE' },
  'UC-2': { what: 'the entry summary package', label: 'ENTRY_SUMMARY_PACKAGE' },
  'SO-84': { what: 'a document for your correction' },
  'SO-85': { what: 'a document for your cancellation' },
  'SO-96': { what: 'a document' },
};
export const asksForDocument = (application: string, code: string): boolean => `${application}-${code}` in ASKS;

export interface CbpRequest {
  /** Says which notice, also after CBP sent it again. */
  key: string;
  what: string;
  /** CBP's number for it; null when the notice has none. */
  number: string | null;
  label: string | null;
  /** The document type as CBP wrote it, when we do not know it. */
  otherType: string | null;
  askedOn: string | null;
  /** When its notice reached us first. */
  heardAt: Date;
  /** Under which other keys it came before: the courtesy copy of ESS-23, Note 2. */
  before: string[];
}

function read(application: string, heardAt: Date, n: StatusNotice, words: string): CbpRequest | null {
  const asks = ASKS[`${application}-${n.code}`];
  if (!asks) return null;
  const type = n.documentType?.trim().toUpperCase() || null;
  const known = type && DIS_LABELS.find((l) => l.code === type || l.label === type);
  const label = known ? known.label : asks.label ?? null;
  return {
    // An officer can ask twice on a day, both times with the entry's own number: then only the words differ.
    key: [application, n.code, `${n.date}${n.time}`, n.requestNumber ?? type ?? '', ...(n.manual ? [createHash('sha256').update(words).digest('hex').slice(0, 8)] : [])].join('-').slice(0, 80),
    what: known ? `${asks.what} (${disLabel(known.label)!.name})` : asks.what,
    number: n.requestNumber ?? null, label, otherType: known ? null : type,
    askedOn: cbpDate(n.date)?.toISOString().slice(0, 10) ?? null, heardAt, before: [],
  };
}

/** The requests in these messages, the oldest message first; returned with the newest first. */
export function requestsIn(messages: Array<{ application: string | null; receivedAt: Date; parsed: unknown }>): CbpRequest[] {
  const found: CbpRequest[] = [];
  for (const m of messages) {
    const application = (m.application ?? '').trim();
    const parsed = m.parsed as ResponseSummary | null;
    for (const n of parsed?.notices ?? []) {
      const request = read(application, m.receivedAt, n, parsed?.conditions?.map((c) => c.guidance).join() ?? '');
      if (!request || found.some((f) => f.key === request.key || f.before.includes(request.key))) continue;
      // CBP's system asks without a number first, and can send a copy with it later. An officer's request always has one.
      const first = application === 'UC' && request.number && !n.manual ? found.find((f) => f.key.startsWith(`UC-${n.code}-`) && !f.number) : undefined;
      if (first) Object.assign(first, { ...request, askedOn: first.askedOn ?? request.askedOn, heardAt: first.heardAt, before: [...first.before, first.key] });
      else found.push(request);
    }
  }
  return found.reverse();
}

/** Those about the entry under the number it has now: a document goes to CBP under that one. */
export async function requestsOf(db: Prisma.TransactionClient, entry: { id: string; cargoRelease: { id: string } | null }, entryNumber: string): Promise<CbpRequest[]> {
  if (!entryNumber) return [];
  return requestsIn(await db.cbpInboundMessage.findMany({
    where: {
      application: { in: ['SO', 'UC'] },
      transmission: { entryNumber, OR: [{ entityType: 'abi_document', entityId: entry.id }, ...(entry.cargoRelease ? [{ entityType: 'cargo_release', entityId: entry.cargoRelease.id }] : [])] },
    },
    orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }], select: { application: true, receivedAt: true, parsed: true },
  }));
}
