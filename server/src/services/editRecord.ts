/**
 * Saving what a person changed. The record is read, checked and written while
 * it is locked: two saves run one after the other, and a send that starts
 * meanwhile waits and then sees the change, or the save sees the send. Answer
 * the request after this returns: only then is it saved.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';

type Table = 'filings' | 'abi_documents' | 'inbond_filings' | 'air_house_waybills';

export async function editRecord<T>(table: Table, id: string, orgId: string, work: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT 1 FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid FOR UPDATE`;
    return work(db);
  });
}

/** The screen opened an older version than the one saved now. A screen that does not say which one it opened is let through. */
export function isStale(body: unknown, record: { version: number }): boolean {
  const opened = (body as { version?: unknown } | null | undefined)?.version;
  return opened !== undefined && opened !== record.version;
}
export const STALE = {
  error: 'Not saved. This was changed somewhere else after you opened it. Reload the page to see the latest, then make your change again.',
  code: 'STALE_VERSION',
};

/** A send that lost to an edit; what was built is not what is saved now. */
export const CHANGED_WHILE_SENDING = {
  error: 'This was changed while it was being sent, so nothing went to CBP. Check it and send it again.',
  code: 'CHANGED_WHILE_SENDING',
};
