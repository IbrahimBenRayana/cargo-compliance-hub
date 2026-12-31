/**
 * Saving what a person changed. The record is read, checked and written while
 * it is locked: two saves run one after the other, and a send that starts
 * meanwhile waits and then sees the change, or the save sees the send. Answer
 * the request after this returns: only then is it saved. What changed goes into
 * the history with it; a save that changes nothing leaves no row there.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { changesBetween } from './history/changes.js';
import { record, type HistoryActor } from './history/record.js';

/** `kept`: what a person enters. The other columns are derived from it, or are ours. */
const TABLES = {
  filings: { entity: 'filing', action: 'filing.updated', kept: ['filing_type', 'client_id', 'isf_filer_mode', 'house_bill_scac', 'importer_name', 'importer_number', 'consignee_name', 'consignee_number', 'consignee_address', 'manufacturer', 'seller', 'buyer', 'ship_to_party', 'container_stuffing_location', 'consolidator', 'master_bol', 'house_bol', 'scac_code', 'vessel_name', 'voyage_number', 'foreign_port_of_unlading', 'place_of_delivery', 'estimated_departure', 'estimated_arrival', 'estimated_lading', 'bond_type', 'bond_surety_code', 'bond_reference_number', 'isf5_data', 'commodities', 'containers'] },
  abi_documents: { entity: 'abi_document', action: 'abi_document.updated', kept: ['client_id', 'payload'] },
  // Its client has a row of its own (routes/inbond.ts).
  inbond_filings: { entity: 'inbond_filing', action: 'inbond.updated', kept: ['entry_type', 'payload'] },
  air_house_waybills: { entity: 'air_house_waybill', action: 'air_hawb.updated', kept: ['mawb_prefix', 'mawb_serial', 'hawb_number', 'payload'] },
} as const;
type Table = keyof typeof TABLES;

/** `body` is the request: it may say which version the screen opened, and which browser tab it is. */
export async function editRecord<T>(
  table: Table, id: string, by: HistoryActor, body: unknown, work: (db: Prisma.TransactionClient) => Promise<T>,
  /** When it was more than typing: what the history calls it. */
  as: { action?: string; details?: Prisma.InputJsonObject } = {},
): Promise<T> {
  const { entity, action, kept } = TABLES[table];
  return prisma.$transaction(async (db) => {
    // The history keeps times as the database writes them: always in UTC.
    await db.$queryRaw`SELECT set_config('app.editor', ${opened(body).editor ?? ''}, true), set_config('TimeZone', 'UTC', true)`;
    const read = async (lock = Prisma.empty) => {
      const [row] = await db.$queryRaw<Array<{ entered: Record<string, unknown> }>>`
        SELECT to_jsonb(t) AS entered FROM ${Prisma.raw(table)} AS t WHERE id = ${id}::uuid AND org_id = ${by.orgId}::uuid ${lock}`;
      return row && Object.fromEntries(kept.map((k) => [k, row.entered[k]]));
    };
    const before = await read(Prisma.sql`FOR UPDATE`);
    const done = await work(db);
    const after = before && await read();
    if (!after) return done;
    const changes = changesBetween(before, after);
    if (changes.list.length > 0) await record(db, by, { action: as.action ?? action, entityType: entity, entityId: id, details: as.details, changes });
    return done;
  });
}

function opened(body: unknown): { version?: unknown; editor?: string } {
  const { version, editor } = (body ?? {}) as { version?: unknown; editor?: unknown };
  return { version, ...(typeof editor === 'string' && /^[0-9a-f-]{36}$/.test(editor) && { editor }) };
}

/**
 * Somebody else saved after this screen opened the record. Not when that was
 * this tab itself: its save arrived, but the answer got lost on the way back.
 * A screen that does not say what it opened is let through.
 */
export function isStale(body: unknown, record: { version: number; lastEditor: string | null }): boolean {
  const { version, editor } = opened(body);
  return version !== undefined && version !== record.version && !(editor && editor === record.lastEditor);
}
export const STALE = {
  error: 'Not saved. This was changed somewhere else after you opened it. Reload the page to see the latest, then make your change again.',
  code: 'STALE_VERSION',
};

export const STALE_SEND = {
  error: 'Not sent. This was changed somewhere else after you opened it. Reload the page, check it, then send it.',
  code: 'STALE_VERSION',
};

/** A send that lost to an edit; what was built is not what is saved now. */
export const CHANGED_WHILE_SENDING = {
  error: 'This was changed while it was being sent, so nothing went to CBP. Check it and send it again.',
  code: 'CHANGED_WHILE_SENDING',
};
