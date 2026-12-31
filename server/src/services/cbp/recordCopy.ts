/**
 * The record a send is about, as rows for the off-site copy
 * (services/offsiteCopy.ts), and back into a restored database
 * (services/settleRestore.ts). Postgres itself reads and writes the rows, so
 * every column comes back exactly, also one added later.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { AIR_ENTITY } from './airAmsVerdicts.js';

export interface RecordRow { table: string; row: Record<string, unknown> & { id: string } }

/** Where each kind of record is. An event belongs to its in-bond, and the send changes both. */
const TABLES: Record<string, string> = {
  filing: 'filings', abi_document: 'abi_documents', inbond_filing: 'inbond_filings', inbond_event: 'inbond_events', cargo_release: 'cargo_releases',
  manifest_query: 'manifest_queries', dis_submission: 'dis_submissions', [AIR_ENTITY]: 'air_house_waybills',
};
/** What a record belongs to: it cannot come back without that. */
const PARENT: Record<string, [table: string, link: string]> = { inbond_event: ['inbond_filings', 'filing_id'], cargo_release: ['abi_documents', 'abi_document_id'] };
/** What a record means is only clear with this one: an entry whose release was given up, or never left, is filed together with it. */
const CHILD: Record<string, [table: string, link: string]> = { abi_document: ['cargo_releases', 'abi_document_id'] };
/** Links a record can do without: the other row may never have been sent, and be lost. */
const OPTIONAL_LINKS: Record<string, Record<string, string>> = {
  filings: { client_id: 'clients' },
  abi_documents: { filing_id: 'filings', manifest_query_id: 'manifest_queries', client_id: 'clients' },
  manifest_queries: { filing_id: 'filings' },
  inbond_filings: { client_id: 'clients' },
  dis_submissions: { abi_document_id: 'abi_documents', document_id: 'documents', created_by: 'users' },
};

async function readRow(db: Prisma.TransactionClient, table: string, id: string, column = 'id'): Promise<RecordRow[]> {
  const rows = await db.$queryRaw<Array<{ row: RecordRow['row'] }>>`SELECT to_jsonb(t) AS row FROM ${Prisma.raw(table)} t WHERE ${Prisma.raw(column)} = ${id}::uuid`;
  return rows.map(({ row }) => ({ table, row }));
}

/** An entry and its release always come together, the entry first. */
export async function readRecord(entityType: string, entityId: string, db: Prisma.TransactionClient = prisma): Promise<RecordRow[]> {
  const table = TABLES[entityType];
  if (!table) return []; // a test message: it is about no record
  const rows = await readRow(db, table, entityId);
  const [childTable, childLink] = CHILD[entityType] ?? [];
  if (childTable && rows.length > 0) return [...rows, ...(await readRow(db, childTable, entityId, childLink))];
  const [parentTable, link] = PARENT[entityType] ?? [];
  const parent = link && rows[0]?.row[link];
  return parent ? [...(await readRow(db, parentTable!, String(parent))), ...rows] : rows;
}

/** Puts the rows back as they were. Throws when the database cannot hold them, such as for a user or organization it does not know. Returns the drafts that had to give up their number. */
export async function writeRecord(db: Prisma.TransactionClient, rows: RecordRow[]): Promise<string[]> {
  const gaveUp: Array<{ id: string }> = [];
  for (const { table, row } of rows) {
    if (!Object.values(TABLES).includes(table)) throw new Error(`Not a table of records: ${table}`);
    const [now] = await readRow(db, table, row.id);
    const values: RecordRow['row'] = { ...row };
    if (table === 'abi_documents') {
      // The stored answers have new ids here; replaying them set this. Not when the copy is from before that answer was applied.
      const sameRelease = now?.row.cargo_release_status === values.cargo_release_status;
      values.release_answer_id = sameRelease ? now?.row.release_answer_id ?? null : null;
      // Another draft had this number at the backup, so it was deleted or got another one since. It cannot be sent without.
      // Not one whose release CBP has or may have under it: that is for a person.
      gaveUp.push(...await db.$queryRaw<Array<{ id: string }>>`UPDATE abi_documents SET entry_number = NULL, payload = payload - 'entryNumber', updated_at = now()
        WHERE entry_number = ${values.entry_number as string} AND id <> ${row.id}::uuid AND last_transmission_id IS NULL AND status = 'DRAFT'
          AND NOT EXISTS (SELECT 1 FROM cargo_releases r WHERE r.abi_document_id = abi_documents.id AND (r.pending_action IS NOT NULL OR r.cbp_state <> 'NOT_ON_FILE')) RETURNING id`);
    }
    if (table === 'air_house_waybills') {
      // The same, but a waybill is nothing without its number.
      gaveUp.push(...await db.$queryRaw<Array<{ id: string }>>`DELETE FROM air_house_waybills WHERE org_id = ${values.org_id as string}::uuid AND mawb_prefix = ${values.mawb_prefix as string} AND mawb_serial = ${values.mawb_serial as string}
        AND hawb_number = ${values.hawb_number as string} AND id <> ${row.id}::uuid AND last_transmission_id IS NULL RETURNING id`);
    }
    for (const [column, other] of Object.entries(OPTIONAL_LINKS[table] ?? {})) {
      if (values[column] && (await readRow(db, other, String(values[column]))).length === 0) values[column] = null;
    }
    await putRow(db, table, values);
  }
  return gaveUp.map((r) => r.id);
}

async function putRow(db: Prisma.TransactionClient, table: string, values: RecordRow['row']): Promise<void> {
  const known = await db.$queryRaw<Array<{ name: string }>>`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`;
  // Names from the database itself, not from the copy.
  const columns = known.filter(({ name }) => name in values).map(({ name }) => `"${name}"`);
  await db.$executeRaw`
    INSERT INTO ${Prisma.raw(table)} (${Prisma.raw(columns.join(', '))})
    SELECT ${Prisma.raw(columns.join(', '))} FROM jsonb_populate_record(NULL::${Prisma.raw(table)}, ${JSON.stringify(values)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET ${Prisma.raw(columns.map((c) => `${c} = EXCLUDED.${c}`).join(', '))}`;
}

/** The approval that let a send go (docs/specs/filing-approval.md): it goes with the message, off this server and back. */
export const readApproval = async (id: string): Promise<RecordRow['row']> => (await readRow(prisma, 'filing_approvals', id))[0].row;
/** As used, whatever this database says: its message may have reached CBP. */
export async function putBackApproval(db: Prisma.TransactionClient, row: RecordRow['row']): Promise<void> {
  // One that was still open at the backup was used or replaced since.
  await db.$executeRaw`UPDATE filing_approvals SET status = 'CANCELLED', ended_why = 'Found still open when a backup was restored, after another approval was used.', updated_at = now() WHERE entity_type = ${row.entity_type as string}
    AND entity_id = ${row.entity_id as string}::uuid AND action = ${row.action as string} AND id <> ${row.id}::uuid AND status IN ('REQUESTED', 'APPROVED')`;
  await putRow(db, 'filing_approvals', { ...row, status: 'USED' });
}
