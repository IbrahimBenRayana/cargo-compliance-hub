/**
 * The history as people read it: who, when, what happened and what changed.
 * Only what is named here leaves the server, so a detail that is added to a
 * row later is not shown by accident.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { masked } from '../clients/clientRecords.js';
import type { Change } from './changes.js';

export const FILING_KINDS = ['filing', 'abi_document', 'inbond_filing', 'air_house_waybill'] as const;
export type FilingKind = (typeof FILING_KINDS)[number];

export interface HistoryLine {
  id: string;
  at: Date;
  /** Null: nobody we can name. Of our own people only that it was one of them. */
  by: string | null;
  via: string | null;
  apiKey: string | null;
  action: string;
  changes: Change[];
  /** Changes in the same save that are not listed. */
  more: number;
  facts: { files?: string[]; note?: string; verdict?: string; event?: string; withWarnings?: number; sentAs?: string };
}

const PAGE_SIZE = 20;
const TABLES = { filing: 'filings', abi_document: 'abi_documents', inbond_filing: 'inbond_filings', air_house_waybill: 'air_house_waybills' } as const;

/** What is written under an id of its own, but belongs to the filing. */
const withParts = (kind: FilingKind, id: string) => {
  const own = Prisma.sql`SELECT ${kind}::text AS entity, ${id}::uuid AS id`;
  if (kind === 'abi_document') return Prisma.sql`${own} UNION ALL SELECT 'cargo_release', id FROM cargo_releases WHERE abi_document_id = ${id}::uuid`;
  if (kind === 'inbond_filing') return Prisma.sql`${own} UNION ALL SELECT 'inbond_event', id FROM inbond_events WHERE filing_id = ${id}::uuid`;
  return own;
};

/** Null when the company has no such filing. */
export async function filingHistory(orgId: string, kind: FilingKind, id: string, page: number) {
  const [filing] = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM ${Prisma.raw(TABLES[kind])} WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid`;
  if (!filing) return null;
  // Our own send of an ISF leaves two rows: that it was started, by the send itself, and this one after it.
  const found = Prisma.sql`
    FROM (${withParts(kind, id)}) AS r
    JOIN audit_logs AS a ON a.entity_type = r.entity AND a.entity_id = r.id AND a.org_id = ${orgId}::uuid
      AND NOT (a.action = 'filing.submitted' AND coalesce(a.new_value->>'gateway', '') = 'NATIVE')`;
  const [ids, [{ total, whole }]] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>`SELECT a.id ${found} ORDER BY a.seq DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    // Before the history was complete, rows did not say through what they came.
    prisma.$queryRaw<[{ total: number; whole: boolean }]>`
      SELECT count(*)::int AS total, coalesce(bool_or(a.via IS NOT NULL AND (a.action LIKE '%.created%' OR a.action IN ('filing.duplicated', 'filing.consolidation_created'))), false) AS whole ${found}`,
  ]);
  return { data: await readLines(orgId, ids.map((r) => r.id)), whole, pagination: { page, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)) } };
}

type Json = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function factsOf(d: Json): HistoryLine['facts'] {
  const files = (Array.isArray(d.files) ? d.files : [d]).map((f) => text(isObject(f) ? f.name : null)).filter((n): n is string => !!n);
  const sameBill = isObject(d.sameBill) ? d.sameBill : {};
  const approval = isObject(d.approval) ? d.approval : {};
  const facts = {
    files: files.length > 0 ? files : undefined,
    note: text(d.note) ?? text(d.reason) ?? text(sameBill.reason),
    verdict: text(d.verdict),
    event: text(d.event) ?? text(d.eventAction),
    withWarnings: Array.isArray(d.sentDespite) && d.sentDespite.length > 0 ? d.sentDespite.length : undefined,
    sentAs: text(approval.how),
  };
  return Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
}

/** In the order of the ids. */
async function readLines(orgId: string, ids: string[]): Promise<HistoryLine[]> {
  const rows = await prisma.auditLog.findMany({ where: { id: { in: ids }, orgId }, include: { user: { select: { firstName: true, lastName: true, email: true } } } });
  const clientIds = new Set<string>();
  const details = new Map(rows.map((r) => {
    const d = isObject(r.newValue) ? r.newValue : {};
    const changes = (Array.isArray(d.changes) ? d.changes : []).filter((c): c is Json & Change => isObject(c) && typeof c.field === 'string');
    for (const c of changes) if (c.field === 'client_id') for (const v of [c.from, c.to]) if (typeof v === 'string') clientIds.add(v);
    return [r.id, { d, changes }] as const;
  }));
  const [clients, keys] = await Promise.all([
    clientIds.size === 0 ? [] : prisma.client.findMany({ where: { id: { in: [...clientIds] }, orgId }, select: { id: true, name: true } }),
    prisma.apiKey.findMany({ where: { id: { in: rows.flatMap((r) => r.apiKeyId ?? []) }, orgId }, select: { id: true, name: true } }),
  ]);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const keyName = new Map(keys.map((k) => [k.id, k.name]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    const { d, changes } = details.get(id)!;
    const client = (c: Change): Change => (c.field !== 'client_id' ? c : {
      field: c.field,
      ...(c.from !== undefined && { from: clientName.get(String(c.from)) ?? 'a client that is gone' }),
      ...(c.to !== undefined && { to: clientName.get(String(c.to)) ?? 'a client that is gone' }),
    });
    const now = r.user && ([r.user.firstName, r.user.lastName].filter(Boolean).join(' ') || r.user.email);
    return [{
      id, at: r.createdAt, action: r.action, via: r.via,
      by: r.via === 'STAFF' ? null : r.actorName || now || null,
      apiKey: (r.apiKeyId && keyName.get(r.apiKeyId)) || null,
      // Written without importer numbers; once more, for what was written before that was so.
      changes: masked(changes.map(client).map(({ field, from, to }) => ({ field, ...(from !== undefined && { from }), ...(to !== undefined && { to }) }))),
      more: typeof d.more === 'number' ? d.more : 0,
      facts: masked(factsOf(d)),
    }];
  });
}
