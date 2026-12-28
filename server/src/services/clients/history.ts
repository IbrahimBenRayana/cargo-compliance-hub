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
import type { Actor, Answer } from './clients.js';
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

/** Every ISF and entry of a broker with the numbers it is under, as they were typed. */
const numbered = (orgId: string) => Prisma.sql`
  SELECT id, btrim(coalesce(importer_name, '')) AS name, upper(btrim(coalesce(CASE WHEN filing_type = 'ISF-5' THEN nullif(btrim(isf5_data->>'ISFFilerNumber'), '') END, importer_number, ''))) AS number
  FROM filings WHERE org_id = ${orgId}::uuid
  UNION ALL
  SELECT id, btrim(coalesce(payload->'ior'->>'name', '')), upper(btrim(coalesce(payload->'ior'->>'number', '')))
  FROM abi_documents WHERE org_id = ${orgId}::uuid
  UNION ALL
  -- The broker is the importer: then this is the client's own number. Its name is not on the entry.
  SELECT id, '', upper(btrim(coalesce(payload->'ior'->>'principalOnPoa', '')))
  FROM abi_documents WHERE org_id = ${orgId}::uuid AND payload->'ior'->>'brokerActingAsIor' = 'true'`;

/** The client's filings, as a table to select from. Null when it is not this broker's client. */
async function filingsOf(orgId: string, clientId: string) {
  const client = await prisma.client.findFirst({ where: { id: clientId, orgId }, select: { numbers: { select: { number: true } } } });
  if (!client) return null;
  const own = new Set(client.numbers.map((n) => n.number));
  let typed: Array<{ name: string; number: string }> = [];
  if (own.size > 0) {
    const read = reader(await past(prisma, orgId));
    typed = (await prisma.$queryRaw<typeof typed>`SELECT DISTINCT name, number FROM (${numbered(orgId)}) AS n WHERE number <> ''`).filter((t) => own.has(read(t)?.number ?? ''));
  }
  const byNumber = Prisma.sql`SELECT id FROM (${numbered(orgId)}) AS n WHERE (name, number) IN (SELECT t->>'name', t->>'number' FROM jsonb_array_elements(${JSON.stringify(typed)}::jsonb) AS t)`;
  return Prisma.sql`(
    SELECT 'isf' AS kind, id, filing_type AS type, coalesce(nullif(house_bol, ''), nullif(master_bol, '')) AS ref, NULL AS bill, status, submitted_at AS sent, created_at AS created, client_id
    FROM filings WHERE org_id = ${orgId}::uuid AND (client_id = ${clientId}::uuid OR id IN (${byNumber}))
    UNION ALL
    SELECT 'entry', id, entry_type, entry_number, coalesce(nullif(hbol_number, ''), nullif(mbol_number, '')),
      -- As the entries list says it (src/components/entries/cbpErrors.ts).
      CASE WHEN on_file_uncertain AND pending_action IS NULL AND cbp_state = 'ON_FILE' AND status <> 'CANCELLED' THEN 'REPLACEMENT_REJECTED' ELSE status END, sent_at, created_at, client_id
    FROM abi_documents WHERE org_id = ${orgId}::uuid AND (client_id = ${clientId}::uuid OR id IN (${byNumber}))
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
const recordsOf = (orgId: string, clientId: string) => Prisma.join(
  Object.entries(RECORDS).map(([entity, table]) => Prisma.sql`SELECT ${entity}::text AS entity, id FROM ${Prisma.raw(table)} WHERE org_id = ${orgId}::uuid AND client_id = ${clientId}::uuid`), ' UNION ALL ');

interface DocumentRow { id: string; fileName: string; size: number; documentType: string; added: Date; entity: string; recordId: string; about: string | null; total: number }

/** The files on the client's own records and on its ISFs, newest first. */
export async function clientDocuments(actor: Actor, clientId: string, input: z.output<typeof pageSchema>): Promise<Answer> {
  const { orgId } = actor;
  const theirs = await filingsOf(orgId, clientId);
  if (!theirs) return NOT_FOUND;
  const found = Prisma.sql`
    FROM (${recordsOf(orgId, clientId)} UNION ALL SELECT 'filing', id FROM ${theirs} AS f WHERE kind = 'isf') AS r
    JOIN document_links AS l ON l.entity_type = r.entity AND l.entity_id = r.id
    JOIN documents AS d ON d.id = l.document_id AND d.org_id = ${orgId}::uuid AND d.deleted_at IS NULL`;
  const [rows, [{ total }]] = await Promise.all([
    prisma.$queryRaw<DocumentRow[]>`
      SELECT d.id, d.file_name AS "fileName", d.file_size_bytes AS size, d.document_type AS "documentType", d.created_at AS added, r.entity, r.id AS "recordId",
        CASE r.entity WHEN 'supplier' THEN (SELECT name FROM client_suppliers WHERE id = r.id)
          WHEN 'filing' THEN (SELECT coalesce(nullif(house_bol, ''), nullif(master_bol, '')) FROM filings WHERE id = r.id) END AS about
      ${found} ORDER BY d.created_at DESC, d.id, r.id ${only(input.page)}`,
    prisma.$queryRaw<[{ total: number }]>`SELECT count(*)::int AS total ${found}`,
  ]);
  const data = rows.map((d) => ({ ...d, fileName: withoutSsn(d.fileName) }));
  return paged(actor.role === 'viewer' ? data.map((d) => ({ ...d, fileName: masked(d.fileName) })) : data, input.page, total);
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
