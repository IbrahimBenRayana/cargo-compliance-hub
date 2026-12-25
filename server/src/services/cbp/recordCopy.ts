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
  filing: 'filings', abi_document: 'abi_documents', inbond_filing: 'inbond_filings', inbond_event: 'inbond_events',
  manifest_query: 'manifest_queries', [AIR_ENTITY]: 'air_house_waybills',
};
/** Links a record can do without: the other row may never have been sent, and be lost. */
const OPTIONAL_LINKS: Record<string, Record<string, string>> = {
  abi_documents: { filing_id: 'filings', manifest_query_id: 'manifest_queries' },
  manifest_queries: { filing_id: 'filings' },
};

async function readRow(db: Prisma.TransactionClient, table: string, id: string): Promise<RecordRow[]> {
  const rows = await db.$queryRaw<Array<{ row: RecordRow['row'] }>>`SELECT to_jsonb(t) AS row FROM ${Prisma.raw(table)} t WHERE id = ${id}::uuid`;
  return rows.map(({ row }) => ({ table, row }));
}

export async function readRecord(entityType: string, entityId: string, db: Prisma.TransactionClient = prisma): Promise<RecordRow[]> {
  const table = TABLES[entityType];
  if (!table) return []; // a test message: it is about no record
  const rows = await readRow(db, table, entityId);
  const parent = entityType === 'inbond_event' ? rows[0]?.row.filing_id : undefined;
  return parent ? [...(await readRow(db, 'inbond_filings', String(parent))), ...rows] : rows;
}

/** Puts the rows back as they were. Throws when the database cannot hold them, such as for a user or organization it does not know. */
export async function writeRecord(db: Prisma.TransactionClient, rows: RecordRow[]): Promise<void> {
  for (const { table, row } of rows) {
    if (!Object.values(TABLES).includes(table)) throw new Error(`Not a table of records: ${table}`);
    const [now] = await readRow(db, table, row.id);
    const values: RecordRow['row'] = { ...row };
    // The stored answers have new ids here; replaying them set this.
    if (table === 'abi_documents') values.release_answer_id = now?.row.release_answer_id ?? null;
    for (const [column, other] of Object.entries(OPTIONAL_LINKS[table] ?? {})) {
      if (values[column] && (await readRow(db, other, String(values[column]))).length === 0) values[column] = null;
    }
    const known = await db.$queryRaw<Array<{ name: string }>>`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`;
    // Names from the database itself, not from the copy.
    const columns = known.filter(({ name }) => name in values).map(({ name }) => `"${name}"`);
    await db.$executeRaw`
      INSERT INTO ${Prisma.raw(table)} (${Prisma.raw(columns.join(', '))})
      SELECT ${Prisma.raw(columns.join(', '))} FROM jsonb_populate_record(NULL::${Prisma.raw(table)}, ${JSON.stringify(values)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET ${Prisma.raw(columns.map((c) => `${c} = EXCLUDED.${c}`).join(', '))}`;
  }
}
