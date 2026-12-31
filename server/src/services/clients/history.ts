/**
 * What there is of a client: its filings, its documents, and who changed its
 * file. All read each time; nothing here is kept apart and could be out of date.
 *
 * A filing is the client's when a person chose the client for it, or when it is
 * under one of its importer numbers: the numbers a send is checked against
 * (readiness.ts). It can be both for two clients; then it stands with both, and
 * says so. In-bonds name no importer: only the choice counts.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { masked, withoutSsn } from './clientRecords.js';
import { importerNumberOf, type Actor, type Answer } from './clients.js';
import { past, reader } from './fromFilings.js';

const PAGE_SIZE = 20;
// From an address: anything odd is the first page, or all of them.
const page = z.coerce.number().int().min(1).max(100_000).catch(1);
export const pageSchema = z.object({ page });
export const filingsSchema = z.object({ page, kind: z.enum(['isf', 'entry', 'inbond']).optional().catch(undefined) });

const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Client not found' } };
const paged = (data: unknown[], pageNo: number, total: number, more: object = {}): Answer =>
  ({ httpStatus: 200, body: { data, ...more, pagination: { page: pageNo, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)) } } });
const only = (pageNo: number) => Prisma.sql`LIMIT ${PAGE_SIZE} OFFSET ${(pageNo - 1) * PAGE_SIZE}`;

/** Every ISF and entry of a broker with the number it is under, as it was typed. Where the broker is the importer that is its client's own, and the entry has no name for it. */
const numbered = (orgId: string) => Prisma.sql`
  SELECT id, btrim(coalesce(CASE WHEN filing_type = 'ISF-5' THEN nullif(btrim(isf5_data->>'ISFFilerName'), '') END, importer_name, '')) AS name,
    upper(btrim(coalesce(CASE WHEN filing_type = 'ISF-5' THEN nullif(btrim(isf5_data->>'ISFFilerNumber'), '') END, importer_number, ''))) AS number, false AS principal
  FROM filings WHERE org_id = ${orgId}::uuid
  UNION ALL
  SELECT id, CASE WHEN principal THEN '' ELSE btrim(coalesce(ior->>'name', '')) END, upper(btrim(coalesce(CASE WHEN principal THEN ior->>'principalOnPoa' ELSE ior->>'number' END, ''))), principal
  FROM (SELECT id, ior, coalesce(ior->>'brokerActingAsIor', '') = 'true' AS principal
        -- Taken out of the payload once: that is what costs time.
        FROM (SELECT id, payload->'ior' AS ior FROM abi_documents WHERE org_id = ${orgId}::uuid OFFSET 0) AS p) AS e`;

const NINE = /^\d{9}$/;
/** The same for every way to write one number. */
const start = (number: string) => number.replace(/[^0-9A-Z]/g, '').slice(0, 9);

/** The ISFs and entries under these numbers. */
async function under(orgId: string, numbers: string[]): Promise<string[]> {
  if (numbers.length === 0) return [];
  const own = new Set(numbers);
  const typed = await prisma.$queryRaw<Array<{ name: string; number: string; principal: boolean; ids: string[] }>>`
    SELECT name, number, principal, array_agg(id::text) AS ids FROM (${numbered(orgId)}) AS n
    WHERE left(regexp_replace(number, '[^0-9A-Z]', '', 'g'), 9) = ANY(${numbers.map(start)}) GROUP BY name, number, principal`;
  const bare = (t: { number: string }) => NINE.test(t.number.replace(/\s/g, ''));
  // Which number nine digits without dashes are, the other filings tell. Of a principal CBP is told they are an EIN (iorDeclaration.ts).
  const read = typed.some((t) => bare(t) && !t.principal) ? reader(await past(prisma, orgId)) : null;
  return typed.filter((t) => {
    const number = bare(t) && t.principal ? importerNumberOf(t.number.replace(/\s/g, '').replace(/^(\d{2})/, '$1-')) : bare(t) ? read!(t) : importerNumberOf(t.number);
    return own.has(number?.number ?? '');
  }).flatMap((t) => t.ids);
}

/** The client's filings, as a table to select from. Null when it is not this broker's client. */
export async function filingsOf(orgId: string, clientId: string) {
  const client = await prisma.client.findFirst({ where: { id: clientId, orgId }, select: { numbers: { select: { number: true } } } });
  if (!client) return null;
  const ids = await under(orgId, client.numbers.map((n) => n.number));
  return Prisma.sql`(
    SELECT 'isf' AS kind, id, filing_type AS type, coalesce(nullif(house_bol, ''), nullif(master_bol, '')) AS ref, NULL AS bill, status, submitted_at AS sent, created_at AS created, client_id
    FROM filings WHERE org_id = ${orgId}::uuid AND (client_id = ${clientId}::uuid OR id = ANY(${ids}::uuid[]))
    UNION ALL
    SELECT 'entry', e.id, e.entry_type, e.entry_number, coalesce(nullif(hbol_number, ''), nullif(mbol_number, '')),
      -- As the entries list says it (src/components/entries/cbpErrors.ts and release.ts).
      CASE WHEN e.on_file_uncertain AND e.pending_action IS NULL AND e.cbp_state = 'ON_FILE' AND e.status <> 'CANCELLED' THEN 'REPLACEMENT_REJECTED'
        WHEN r.id IS NOT NULL AND (e.status = 'DRAFT' OR (e.status = 'REJECTED' AND e.pending_action IS NULL AND e.cbp_state <> 'ON_FILE' AND NOT coalesce(e.responded_at >= r.accepted_at, false)))
          THEN CASE WHEN r.status = 'ACCEPTED' AND r.release_date IS NOT NULL THEN 'RELEASED' ELSE 'RELEASE_' || r.status END
        ELSE e.status END, e.sent_at, e.created_at, e.client_id
    FROM abi_documents AS e LEFT JOIN cargo_releases AS r ON r.abi_document_id = e.id AND r.given_up_at IS NULL AND r.status <> 'NOT_SENT'
    WHERE e.org_id = ${orgId}::uuid AND (e.client_id = ${clientId}::uuid OR e.id = ANY(${ids}::uuid[]))
    UNION ALL
    SELECT 'inbond', id, entry_type, inbond_number, primary_bill, status, submitted_at, created_at, client_id
    FROM inbond_filings WHERE org_id = ${orgId}::uuid AND client_id = ${clientId}::uuid
  )`;
}

interface FilingRow { kind: 'isf' | 'entry' | 'inbond'; id: string; type: string; ref: string | null; bill: string | null; status: string; sent: Date | null; created: Date; chosenId: string | null; chosenName: string | null }

/** Newest first, by the day it was sent or, before that, started. */
export async function clientFilings({ orgId }: Actor, clientId: string, input: z.output<typeof filingsSchema>): Promise<Answer> {
  const theirs = await filingsOf(orgId, clientId);
  if (!theirs) return NOT_FOUND;
  const [rows, kinds] = await Promise.all([
    prisma.$queryRaw<FilingRow[]>`
      SELECT f.kind, f.id, f.type, f.ref, f.bill, f.status, f.sent, f.created, c.id AS "chosenId", c.name AS "chosenName"
      FROM ${theirs} AS f LEFT JOIN clients AS c ON c.id = f.client_id AND c.id <> ${clientId}::uuid
      ${input.kind ? Prisma.sql`WHERE f.kind = ${input.kind}` : Prisma.empty}
      ORDER BY coalesce(f.sent, f.created) DESC, f.id ${only(input.page)}`,
    prisma.$queryRaw<Array<{ kind: FilingRow['kind']; count: number }>>`SELECT kind, count(*)::int AS count FROM ${theirs} AS f GROUP BY kind`,
  ]);
  const counts = { isf: 0, entry: 0, inbond: 0, ...Object.fromEntries(kinds.map((k) => [k.kind, k.count])) };
  const total = input.kind ? counts[input.kind] : counts.isf + counts.entry + counts.inbond;
  const data = rows.map(({ chosenId, chosenName, ...f }) => ({ ...f, ...(chosenId && { chosen: { id: chosenId, name: chosenName } }) }));
  return paged(data, input.page, total, { counts });
}

/** The records kept on a client, by their name on files and in the history. */
const RECORDS = { power_of_attorney: 'client_powers_of_attorney', importer_check: 'client_importer_checks', bond: 'client_bonds', supplier: 'client_suppliers' } as const;
/** Also the removed ones: they are hidden, and their history stays. */
export const recordsOf = (orgId: string, clientId: string) => Prisma.join(
  Object.entries(RECORDS).map(([entity, table]) => Prisma.sql`SELECT ${entity}::text AS entity, id FROM ${Prisma.raw(table)} WHERE org_id = ${orgId}::uuid AND client_id = ${clientId}::uuid`), ' UNION ALL ');

interface DocumentRow { id: string; fileName: string; size: number; documentType: string; added: Date; entity: string; recordId: string; about: string | null; total: number }

/** The files on the client's own records and on its filings, newest first. */
export async function clientDocuments(actor: Actor, clientId: string, input: z.output<typeof pageSchema>): Promise<Answer> {
  const { orgId } = actor;
  const theirs = await filingsOf(orgId, clientId);
  if (!theirs) return NOT_FOUND;
  const found = Prisma.sql`
    FROM (${recordsOf(orgId, clientId)} UNION ALL SELECT CASE kind WHEN 'isf' THEN 'filing' WHEN 'entry' THEN 'abi_document' ELSE 'inbond_filing' END, id FROM ${theirs} AS f) AS r
    JOIN document_links AS l ON l.entity_type = r.entity AND l.entity_id = r.id
    JOIN documents AS d ON d.id = l.document_id AND d.org_id = ${orgId}::uuid AND d.deleted_at IS NULL`;
  const [rows, [{ total }]] = await Promise.all([
    prisma.$queryRaw<DocumentRow[]>`
      SELECT d.id, d.file_name AS "fileName", d.file_size_bytes AS size, d.document_type AS "documentType", d.created_at AS added, r.entity, r.id AS "recordId",
        CASE r.entity WHEN 'supplier' THEN (SELECT name FROM client_suppliers WHERE id = r.id)
          WHEN 'filing' THEN (SELECT coalesce(nullif(house_bol, ''), nullif(master_bol, '')) FROM filings WHERE id = r.id)
          WHEN 'abi_document' THEN (SELECT entry_number FROM abi_documents WHERE id = r.id)
          WHEN 'inbond_filing' THEN (SELECT inbond_number FROM inbond_filings WHERE id = r.id) END AS about
      ${found} ORDER BY d.created_at DESC, d.id, r.id ${only(input.page)}`,
    prisma.$queryRaw<[{ total: number }]>`SELECT count(*)::int AS total ${found}`,
  ]);
  const hide = actor.role === 'viewer' ? masked<string> : withoutSsn;
  return paged(rows.map((d) => ({ ...d, fileName: hide(d.fileName), about: d.about && hide(d.about) })), input.page, total);
}

interface ChangeRow { id: string; at: Date; action: string; by: string | null; details: Record<string, unknown> | null }

/** Who changed what in the client's file, and what stood there before. Newest first. */
export async function clientChanges({ orgId }: Actor, clientId: string, input: z.output<typeof pageSchema>): Promise<Answer> {
  if (!await prisma.client.findFirst({ where: { id: clientId, orgId }, select: { id: true } })) return NOT_FOUND;
  const found = Prisma.sql`
    FROM (${recordsOf(orgId, clientId)} UNION ALL SELECT 'client', ${clientId}::uuid) AS r
    JOIN audit_logs AS a ON a.entity_type = r.entity AND a.entity_id = r.id AND a.org_id = ${orgId}::uuid`;
  const [rows, [{ total }]] = await Promise.all([
    prisma.$queryRaw<ChangeRow[]>`
      SELECT a.id, a.created_at AS at, a.action, nullif(btrim(concat(u.first_name, ' ', u.last_name)), '') AS by, a.new_value AS details
      ${found} LEFT JOIN users AS u ON u.id = a.user_id ORDER BY a.created_at DESC, a.id ${only(input.page)}`,
    prisma.$queryRaw<[{ total: number }]>`SELECT count(*)::int AS total ${found}`,
  ]);
  const data = rows.map(({ details, ...change }) => {
    const { clientId: _client, documentId: _document, ...rest } = details ?? {};
    // Written without importer numbers; once more, for whatever was written before that was so.
    return { ...change, details: masked(rest) };
  });
  return paged(data, input.page, total);
}
