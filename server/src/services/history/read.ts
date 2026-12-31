/**
 * The history as people read it: who, when, what happened and what changed.
 * Only what is named here leaves the server, so a detail that is added to a
 * row later is not shown by accident.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { masked } from '../clients/clientRecords.js';
import { changesBetween, type Change } from './changes.js';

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
  facts: {
    names?: string[]; note?: string; event?: string; withWarnings?: number; sentAs?: string;
    /** Of an approval: what it is for. */
    asked?: string;
    /** Of CBP's answer: its kind, which send it answers, the verdict, and what CBP wrote about the filing. */
    answer?: string; answerTo?: { application: string; action: string }; verdict?: string; says?: string[];
  };
}

export type AboutKind = FilingKind | 'client';

const PAGE_SIZE = 20;
const TABLES = { filing: 'filings', abi_document: 'abi_documents', inbond_filing: 'inbond_filings', air_house_waybill: 'air_house_waybills' } as const;

/** What is written under an id of its own, but belongs to the filing. */
const withParts = (kind: FilingKind, id: string) => {
  const own = Prisma.sql`SELECT ${kind}::text AS entity, ${id}::uuid AS id`;
  if (kind === 'abi_document') return Prisma.sql`${own} UNION ALL SELECT 'cargo_release', id FROM cargo_releases WHERE abi_document_id = ${id}::uuid
    UNION ALL SELECT 'dis_submission', id FROM dis_submissions WHERE abi_document_id = ${id}::uuid
    UNION ALL SELECT DISTINCT 'document', entity_id FROM filing_approvals WHERE entity_type = 'document' AND content->>'entryId' = ${id}`;
  if (kind === 'inbond_filing') return Prisma.sql`${own} UNION ALL SELECT 'inbond_event', id FROM inbond_events WHERE filing_id = ${id}::uuid`;
  return own;
};

/** Another row says the same, or it says that something was sent which was not. */
const SHOWN = Prisma.sql`NOT (
  (a.action = 'filing.submitted' AND EXISTS (SELECT 1 FROM audit_logs AS n WHERE n.entity_type = a.entity_type AND n.entity_id = a.entity_id AND n.action = 'filing.native_add' AND n.new_value->>'transmissionId' = a.new_value->>'transmissionId'))
  OR ((a.action IN ('inbond.transmitted', 'inbond.cancel_transmitted', 'inbond.event_transmitted') OR a.action LIKE 'air\\_hawb.%\\_sent') AND (coalesce(a.new_value->>'httpStatus', '') !~ '^2'
    OR EXISTS (SELECT 1 FROM audit_logs AS n WHERE n.entity_type = a.entity_type AND n.entity_id = a.entity_id AND n.action LIKE '%.native\\_%' AND n.created_at BETWEEN a.created_at - interval '5 minutes' AND a.created_at))))`;
/** One of our own people. Older rows do not say so. */
export const STAFF = Prisma.sql`(coalesce(a.via, '') = 'STAFF' OR (a.via IS NULL AND (a.action LIKE 'admin.%' OR EXISTS (SELECT 1 FROM users AS s WHERE s.id = a.user_id AND s.is_platform_admin AND s.org_id <> a.org_id))))`;
interface Found { id: string; staff: boolean }

/** Null when the company has no such filing. */
export async function filingHistory(orgId: string, kind: FilingKind, id: string, page: number, size = PAGE_SIZE) {
  const [filing] = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM ${Prisma.raw(TABLES[kind])} WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid`;
  if (!filing) return null;
  const found = Prisma.sql`
    FROM (${withParts(kind, id)}) AS r
    JOIN audit_logs AS a ON a.entity_type = r.entity AND a.entity_id = r.id AND a.org_id = ${orgId}::uuid AND ${SHOWN}`;
  const [ids, [{ total, whole }]] = await Promise.all([
    prisma.$queryRaw<Found[]>`SELECT a.id, ${STAFF} AS staff ${found} ORDER BY a.seq DESC LIMIT ${size} OFFSET ${(page - 1) * size}`,
    // Before the history was complete, rows did not say through what they came.
    prisma.$queryRaw<[{ total: number; whole: boolean }]>`
      SELECT count(*)::int AS total, coalesce(bool_or(a.via IS NOT NULL AND (a.action LIKE '%.created%' OR a.action IN ('filing.duplicated', 'filing.consolidation_created'))), false) AS whole ${found}`,
  ]);
  return { data: await readLines(orgId, ids), whole, pagination: { page, pageSize: size, total, totalPages: Math.max(1, Math.ceil(total / size)) } };
}

type Json = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const texts = (v: unknown) => (Array.isArray(v) ? v.map(text).filter((x): x is string => !!x) : []);

function factsOf(action: string, d: Json, person: string | undefined): HistoryLine['facts'] {
  const named = (Array.isArray(d.files) ? d.files : [d]).map((f) => (isObject(f) ? text(f.name) ?? text(f.fileName) ?? text(f.email) ?? text(f.requestNumber) : undefined));
  const names = [...named, person, action === 'entry_number.draw' ? text(d.entryNumber) : undefined].filter((n): n is string => !!n);
  const sameBill = isObject(d.sameBill) ? d.sameBill : {};
  const approval = isObject(d.approval) ? d.approval : {};
  const to = isObject(d.answerTo) ? { application: text(d.answerTo.application), action: text(d.answerTo.action) } : {};
  const says = texts(d.says);
  const facts = {
    names: names.length > 0 ? names : undefined,
    note: text(d.note) ?? text(d.reason) ?? text(sameBill.reason),
    event: text(d.event) ?? text(d.eventAction),
    withWarnings: Array.isArray(d.sentDespite) && d.sentDespite.length > 0 ? d.sentDespite.length : undefined,
    sentAs: text(approval.how),
    asked: action.startsWith('approvals.') ? text(d.action) : undefined,
    ...(action === 'cbp.answered' && { answer: text(d.application), answerTo: to.application && to.action ? to : undefined, verdict: text(d.verdict), says: says.length > 0 ? says : undefined }),
  };
  return Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
}

/** Written as what stood there and what stands there, before there was a list of changes. */
const BOTH = /^(approvals\.(settings|licence_number)_changed|organization\.send_stops_changed|pga_\w+\.updated)$/;

/** Each way a row can say what changed, as one list. */
function changesOf(action: string, before: unknown, d: Json): Change[] {
  if (Array.isArray(d.changes)) return (d.changes as unknown[]).flatMap((c): Change[] => (isObject(c) && typeof c.field === 'string' ? [{ field: c.field, from: c.from, to: c.to }] : []));
  if (BOTH.test(action) && isObject(before)) return changesBetween(before, d).list;
  const was = isObject(d.was) ? d.was : {};
  // The id of a number says nothing to a reader; which number it is stands beside it.
  const fields = (Array.isArray(d.changed) ? texts(d.changed) : Object.keys(was)).filter((f) => f !== 'numberId');
  const list = fields.map((f): Change => changesBetween({ [f]: Array.isArray(was[f]) ? texts(was[f]).join(', ') : was[f] }, { [f]: Array.isArray(d[f]) ? texts(d[f]).join(', ') : d[f] }).list[0] ?? { field: f });
  const [added, removed] = [texts(d.numbersAdded).join(', '), texts(d.numbersRemoved).join(', ')];
  return added || removed ? [...list.filter((c) => c.field !== 'numbers'), { field: 'numbers', from: removed || undefined, to: added || undefined }] : list;
}

/** In the order of the ids. */
export async function readLines(orgId: string, found: Found[], withAbout = false): Promise<HistoryLine[]> {
  const staff = new Set(found.flatMap((f) => (f.staff ? [f.id] : [])));
  const rows = await prisma.auditLog.findMany({ where: { id: { in: found.map((f) => f.id) }, orgId }, include: { user: { select: { firstName: true, lastName: true, email: true } } } });
  const clientIds = new Set<string>();
  const details = new Map(rows.map((r) => {
    const d = isObject(r.newValue) ? r.newValue : {};
    const changes = changesOf(r.action, r.oldValue, d);
    for (const c of changes) if (c.field === 'client_id') for (const v of [c.from, c.to]) if (typeof v === 'string') clientIds.add(v);
    return [r.id, { d, changes }] as const;
  }));
  // Whose right to approve it is about.
  const approverOf = (r: { action: string; entityType: string | null; entityId: string | null }) => (r.action.startsWith('approvals.') && r.entityType === 'user' ? r.entityId : null) ?? undefined;
  const approverIds = rows.flatMap((r) => approverOf(r) ?? []);
  const [clients, keys, approvers] = await Promise.all([
    clientIds.size === 0 ? [] : prisma.client.findMany({ where: { id: { in: [...clientIds] }, orgId }, select: { id: true, name: true } }),
    prisma.apiKey.findMany({ where: { id: { in: rows.flatMap((r) => r.apiKeyId ?? []) }, orgId }, select: { id: true, name: true } }),
    approverIds.length === 0 ? [] : prisma.user.findMany({ where: { id: { in: approverIds }, orgId }, select: { id: true, firstName: true, lastName: true, email: true } }),
  ]);
  const about = withAbout ? await aboutOf(orgId, rows) : null;
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const keyName = new Map(keys.map((k) => [k.id, k.name]));
  const nameOf = (u: { firstName: string | null; lastName: string | null; email: string }) => [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email;
  const approverName = new Map(approvers.map((u) => [u.id, nameOf(u)]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return found.flatMap(({ id }) => {
    const r = byId.get(id);
    if (!r) return [];
    const { d, changes } = details.get(id)!;
    const client = (c: Change): Change => (c.field !== 'client_id' ? c : {
      field: c.field,
      ...(c.from !== undefined && { from: clientName.get(String(c.from)) ?? 'a client that is gone' }),
      ...(c.to !== undefined && { to: clientName.get(String(c.to)) ?? 'a client that is gone' }),
    });
    return [{
      id, at: r.createdAt, action: r.action, via: staff.has(id) ? 'STAFF' : r.via,
      by: staff.has(id) ? null : r.actorName || (r.user && nameOf(r.user)) || null,
      apiKey: (r.apiKeyId && keyName.get(r.apiKeyId)) || null,
      // Written without importer numbers; once more, for what was written before that was so.
      changes: masked(changes.map(client).map(({ field, from, to }) => ({ field, ...(from !== undefined && { from }), ...(to !== undefined && { to }) }))),
      more: typeof d.more === 'number' ? d.more : 0,
      facts: masked({ ...factsOf(r.action, d, approverName.get(approverOf(r) ?? '')), ...(r.entityType === 'document' && r.action.startsWith('approvals.') && { asked: 'DOCUMENT' }) }),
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
  const [releases, events, documents, asked] = await Promise.all([
    find(idsOf('cargo_release'), (where) => prisma.cargoRelease.findMany({ where, select: { id: true, abiDocumentId: true } })),
    find(idsOf('inbond_event'), ({ id }) => prisma.inbondEvent.findMany({ where: { id, filing: { orgId } }, select: { id: true, filingId: true } })),
    find(idsOf('dis_submission'), (where) => prisma.disSubmission.findMany({ where: { ...where, abiDocumentId: { not: null } }, select: { id: true, abiDocumentId: true } })),
    // What approval was asked for says which entry a document goes with.
    find(idsOf('document'), ({ id, orgId }) => prisma.filingApproval.findMany({ where: { orgId, entityType: 'document', entityId: id }, select: { entityId: true, content: true } })),
  ]);
  const ofEntries = [...documents.map((d) => [d.id, d.abiDocumentId!]), ...asked.map((a) => [a.entityId, (a.content as { entryId: string }).entryId])];
  const [filings, entries, inbonds, bills, clients] = await Promise.all([
    find(idsOf('filing'), (where) => prisma.filing.findMany({ where, select: { id: true, houseBol: true, masterBol: true } })),
    find([...idsOf('abi_document'), ...releases.map((r) => r.abiDocumentId), ...ofEntries.map(([, entry]) => entry)], (where) => prisma.abiDocument.findMany({ where, select: { id: true, entryNumber: true } })),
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
  for (const [id, entryId] of ofEntries) { const entry = things.get(entryId); if (entry) things.set(id, entry); }
  for (const e of events) { const inbond = things.get(e.filingId); if (inbond) things.set(e.id, inbond); }
  return new Map(rows.flatMap((r) => {
    const thing = (r.entityId && things.get(r.entityId)) || things.get(clientOf(r) ?? '');
    return thing ? [[r.id, thing] as const] : [];
  }));
}

/** By the first part of the action. Whatever is in none of these is SETTINGS, so everything is somewhere, once. */
const TOPICS = {
  FILINGS: ['filing', 'abi_document', 'entry', 'entry_number', 'release', 'inbond', 'air_hawb', 'air_ams', 'cbp', 'manifest_query', 'tracking', 'fda'],
  APPROVALS: ['approvals'],
  CLIENTS: ['client', 'power_of_attorney', 'importer_check', 'bond', 'supplier', 'pga_party', 'pga_product', 'importer_profile'],
  TEAM: ['user', 'member', 'invitation'],
};
export const TOPIC_NAMES = ['FILINGS', 'APPROVALS', 'DOCUMENTS', 'CLIENTS', 'TEAM', 'SETTINGS'] as const;
export type Topic = (typeof TOPIC_NAMES)[number];

const TOPIC = Prisma.sql`CASE
  WHEN a.action LIKE 'document.%' OR a.action LIKE 'dis.%' OR a.action LIKE 'extraction.%' OR a.action LIKE 'audit\\_pack.%' OR a.action LIKE '%.file\\_%' THEN 'DOCUMENTS'
  WHEN a.action LIKE 'admin.user\\_%' OR a.action = 'admin.setup_link_made' THEN 'TEAM'
  ${Prisma.join(Object.entries(TOPICS).map(([topic, words]) => Prisma.sql`WHEN split_part(a.action, '.', 1) IN (${Prisma.join(words)}) THEN ${topic}`), ' ')}
  ELSE 'SETTINGS' END`;

export interface Reader { orgId: string; userId: string; role: string }
export interface CompanyFilter { person?: string; topic?: Topic; from?: Date; until?: Date; /** Only what is older than this row: the `next` of the page before. */ before?: number; size: number }
/** Counting further would read all of a long history for every page. */
export const COUNTED = 10_000;
export const seesAll = ({ role }: Pick<Reader, 'role'>) => role === 'owner' || role === 'admin';

/** Everything in the company for its owners and admins; the others see what they did themselves. */
export async function companyHistory(reader: Reader, f: CompanyFilter) {
  const person = seesAll(reader) ? f.person : reader.userId;
  const found = Prisma.sql`FROM audit_logs AS a WHERE ${Prisma.join([
    Prisma.sql`a.org_id = ${reader.orgId}::uuid`,
    SHOWN,
    // What one of our people did is not said to be theirs, so nor is it found by them.
    ...(person ? [Prisma.sql`a.user_id = ${person}::uuid AND NOT ${STAFF}`] : []),
    ...(f.topic ? [Prisma.sql`${TOPIC} = ${f.topic}`] : []),
    ...(f.from ? [Prisma.sql`a.created_at >= ${f.from}`] : []),
    ...(f.until ? [Prisma.sql`a.created_at < ${f.until}`] : []),
    ...(f.before !== undefined ? [Prisma.sql`a.seq < ${f.before}`] : []),
  ], ' AND ')}`;
  const [rows, counted] = await Promise.all([
    prisma.$queryRaw<Array<Found & { seq: number }>>`SELECT a.id, a.seq, ${STAFF} AS staff ${found} ORDER BY a.seq DESC LIMIT ${f.size + 1}`,
    f.before !== undefined ? null : prisma.$queryRaw<[{ total: number }]>`SELECT count(*)::int AS total FROM (SELECT 1 ${found} LIMIT ${COUNTED + 1}) AS counted`,
  ]);
  const page = rows.slice(0, f.size);
  return { data: await readLines(reader.orgId, page, true), next: rows.length > f.size ? page[page.length - 1].seq : null, total: counted && counted[0].total };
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
        FROM audit_logs AS a WHERE a.org_id = ${reader.orgId}::uuid AND a.user_id IS NOT NULL AND NOT ${STAFF}
          AND NOT EXISTS (SELECT 1 FROM users AS u WHERE u.id = a.user_id AND u.org_id = a.org_id)
        ORDER BY a.user_id, a.seq DESC) AS gone
    ) AS people ORDER BY lower(name), id`;
}
