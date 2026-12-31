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
  /** What it is about, where the list holds more than one thing. */
  about?: { kind: AboutKind; id: string; label: string | null };
  /** `names`: of files, or of what was made, changed or removed. */
  facts: { names?: string[]; note?: string; verdict?: string; event?: string; withWarnings?: number; sentAs?: string };
}

export type AboutKind = FilingKind | 'client';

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
  const names = (Array.isArray(d.files) ? d.files : [d]).map((f) => (isObject(f) ? text(f.name) ?? text(f.fileName) ?? text(f.email) ?? text(f.requestNumber) : undefined)).filter((n): n is string => !!n);
  const sameBill = isObject(d.sameBill) ? d.sameBill : {};
  const approval = isObject(d.approval) ? d.approval : {};
  const facts = {
    names: names.length > 0 ? names : undefined,
    note: text(d.note) ?? text(d.reason) ?? text(sameBill.reason),
    verdict: text(d.verdict),
    event: text(d.event) ?? text(d.eventAction),
    withWarnings: Array.isArray(d.sentDespite) && d.sentDespite.length > 0 ? d.sentDespite.length : undefined,
    sentAs: text(approval.how),
  };
  return Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
}

/** In the order of the ids. */
async function readLines(orgId: string, ids: string[], withAbout = false): Promise<HistoryLine[]> {
  const rows = await prisma.auditLog.findMany({ where: { id: { in: ids }, orgId }, include: { user: { select: { firstName: true, lastName: true, email: true } } } });
  const clientIds = new Set<string>();
  const details = new Map(rows.map((r) => {
    const d = isObject(r.newValue) ? r.newValue : {};
    const listed: unknown[] = Array.isArray(d.changes) ? d.changes : [];
    const changes = listed.flatMap((c): Change[] => (isObject(c) && typeof c.field === 'string' ? [{ field: c.field, from: c.from, to: c.to }] : []));
    for (const c of changes) if (c.field === 'client_id') for (const v of [c.from, c.to]) if (typeof v === 'string') clientIds.add(v);
    return [r.id, { d, changes }] as const;
  }));
  const [clients, keys] = await Promise.all([
    clientIds.size === 0 ? [] : prisma.client.findMany({ where: { id: { in: [...clientIds] }, orgId }, select: { id: true, name: true } }),
    prisma.apiKey.findMany({ where: { id: { in: rows.flatMap((r) => r.apiKeyId ?? []) }, orgId }, select: { id: true, name: true } }),
  ]);
  const about = withAbout ? await aboutOf(orgId, rows) : null;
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
      ...(about?.has(id) && { about: about.get(id) }),
    }];
  });
}

/** The filing or client each row belongs to; nothing for what is gone, or was never one. */
async function aboutOf(orgId: string, rows: Array<{ id: string; entityType: string | null; entityId: string | null; newValue: unknown }>): Promise<Map<string, NonNullable<HistoryLine['about']>>> {
  const idsOf = (type: string) => [...new Set(rows.flatMap((r) => (r.entityType === type && r.entityId ? [r.entityId] : [])))];
  const clientOf = (r: (typeof rows)[number]) => (r.entityType === 'client' ? r.entityId : isObject(r.newValue) ? text(r.newValue.clientId) : undefined) ?? undefined;
  const clientIds = [...new Set(rows.flatMap((r) => clientOf(r) ?? []))].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const find = <T>(ids: string[], read: (where: { id: { in: string[] }; orgId: string }) => Promise<T[]>) => (ids.length === 0 ? Promise.resolve([] as T[]) : read({ id: { in: ids }, orgId }));
  const [releases, events] = await Promise.all([
    find(idsOf('cargo_release'), (where) => prisma.cargoRelease.findMany({ where, select: { id: true, abiDocumentId: true } })),
    find(idsOf('inbond_event'), ({ id }) => prisma.inbondEvent.findMany({ where: { id, filing: { orgId } }, select: { id: true, filingId: true } })),
  ]);
  const [filings, entries, inbonds, bills, clients] = await Promise.all([
    find(idsOf('filing'), (where) => prisma.filing.findMany({ where, select: { id: true, houseBol: true, masterBol: true } })),
    find([...idsOf('abi_document'), ...releases.map((r) => r.abiDocumentId)], (where) => prisma.abiDocument.findMany({ where, select: { id: true, entryNumber: true } })),
    find([...idsOf('inbond_filing'), ...events.map((e) => e.filingId)], (where) => prisma.inbondFiling.findMany({ where, select: { id: true, inbondNumber: true } })),
    find(idsOf('air_house_waybill'), (where) => prisma.airHouseWaybill.findMany({ where, select: { id: true, mawbPrefix: true, mawbSerial: true, hawbNumber: true } })),
    find(clientIds, (where) => prisma.client.findMany({ where, select: { id: true, name: true } })),
  ]);
  const things = new Map<string, NonNullable<HistoryLine['about']>>();
  for (const f of filings) things.set(f.id, { kind: 'filing', id: f.id, label: f.houseBol || f.masterBol || null });
  for (const e of entries) things.set(e.id, { kind: 'abi_document', id: e.id, label: e.entryNumber || null });
  for (const i of inbonds) things.set(i.id, { kind: 'inbond_filing', id: i.id, label: i.inbondNumber || null });
  for (const b of bills) things.set(b.id, { kind: 'air_house_waybill', id: b.id, label: `${b.mawbPrefix}-${b.mawbSerial} ${b.hawbNumber}` });
  for (const c of clients) things.set(c.id, { kind: 'client', id: c.id, label: masked(c.name) });
  for (const r of releases) { const entry = things.get(r.abiDocumentId); if (entry) things.set(r.id, entry); }
  for (const e of events) { const inbond = things.get(e.filingId); if (inbond) things.set(e.id, inbond); }
  return new Map(rows.flatMap((r) => {
    const thing = (r.entityId && things.get(r.entityId)) || things.get(clientOf(r) ?? '');
    return thing ? [[r.id, thing] as const] : [];
  }));
}

/** By the first part of the action. Whatever is in none of these is SETTINGS, so everything is somewhere. */
const TOPICS = {
  FILINGS: ['filing', 'abi_document', 'entry', 'release', 'inbond', 'air_hawb', 'air_ams', 'cbp', 'manifest_query', 'tracking', 'fda'],
  APPROVALS: ['approvals'],
  CLIENTS: ['client', 'power_of_attorney', 'importer_check', 'bond', 'supplier', 'pga_party', 'pga_product', 'importer_profile'],
  TEAM: ['user', 'member', 'invitation'],
} as const;
export const TOPIC_NAMES = ['FILINGS', 'APPROVALS', 'DOCUMENTS', 'CLIENTS', 'TEAM', 'SETTINGS'] as const;
export type Topic = (typeof TOPIC_NAMES)[number];

const IS_FILE = Prisma.sql`(a.action LIKE 'document.%' OR a.action LIKE '%.file\\_%')`;
const startsWith = (words: readonly string[]) => Prisma.sql`split_part(a.action, '.', 1) IN (${Prisma.join([...words])})`;
function inTopic(topic: Topic): Prisma.Sql {
  if (topic === 'DOCUMENTS') return IS_FILE;
  if (topic === 'SETTINGS') return Prisma.sql`NOT ${IS_FILE} AND NOT ${startsWith(Object.values(TOPICS).flat())}`;
  return Prisma.sql`NOT ${IS_FILE} AND ${startsWith(TOPICS[topic])}`;
}

export interface Reader { orgId: string; userId: string; role: string }
export interface CompanyFilter { person?: string; topic?: Topic; from?: Date; until?: Date; /** Nothing newer than this row, so that pages do not shift while they are read. */ newest?: number; page: number; size: number }
export const seesAll = ({ role }: Pick<Reader, 'role'>) => role === 'owner' || role === 'admin';

/** Everything in the company for its owners and admins; the others see what they did themselves. */
export async function companyHistory(reader: Reader, f: CompanyFilter) {
  const person = seesAll(reader) ? f.person : reader.userId;
  const found = Prisma.sql`FROM audit_logs AS a WHERE ${Prisma.join([
    Prisma.sql`a.org_id = ${reader.orgId}::uuid`,
    Prisma.sql`NOT (a.action = 'filing.submitted' AND coalesce(a.new_value->>'gateway', '') = 'NATIVE')`,
    // What one of our people did is not said to be theirs, so nor is it found by them.
    ...(person ? [Prisma.sql`a.user_id = ${person}::uuid AND a.via IS DISTINCT FROM 'STAFF'`] : []),
    ...(f.topic ? [inTopic(f.topic)] : []),
    ...(f.from ? [Prisma.sql`a.created_at >= ${f.from}`] : []),
    ...(f.until ? [Prisma.sql`a.created_at < ${f.until}`] : []),
    ...(f.newest !== undefined ? [Prisma.sql`a.seq <= ${f.newest}`] : []),
  ], ' AND ')}`;
  const [ids, [{ total, newest }]] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>`SELECT a.id ${found} ORDER BY a.seq DESC LIMIT ${f.size} OFFSET ${(f.page - 1) * f.size}`,
    prisma.$queryRaw<[{ total: number; newest: number | null }]>`SELECT count(*)::int AS total, max(a.seq) AS newest ${found}`,
  ]);
  return { data: await readLines(reader.orgId, ids.map((r) => r.id), true), newest, pagination: { page: f.page, pageSize: f.size, total, totalPages: Math.max(1, Math.ceil(total / f.size)) } };
}

/** Who can be chosen in the filter: the team, and who is in the history but no longer on it. */
export async function historyPeople(reader: Reader): Promise<Array<{ id: string; name: string }>> {
  if (!seesAll(reader)) return [];
  return prisma.$queryRaw`
    SELECT DISTINCT ON (lower(name), id) id, name FROM (
      SELECT id, coalesce(nullif(btrim(concat(first_name, ' ', last_name)), ''), email) AS name FROM users WHERE org_id = ${reader.orgId}::uuid
      UNION ALL
      SELECT user_id, name FROM (
        SELECT DISTINCT ON (a.user_id) a.user_id, coalesce(a.actor_name, 'Someone whose account is gone') AS name
        FROM audit_logs AS a WHERE a.org_id = ${reader.orgId}::uuid AND a.user_id IS NOT NULL AND a.via IS DISTINCT FROM 'STAFF'
          AND NOT EXISTS (SELECT 1 FROM users AS u WHERE u.id = a.user_id AND u.org_id = a.org_id)
        ORDER BY a.user_id, a.seq DESC) AS gone
    ) AS people ORDER BY lower(name), id`;
}
