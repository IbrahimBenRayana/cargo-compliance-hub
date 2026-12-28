/**
 * Saving what a person changed. The record is read, checked and written while
 * it is locked: two saves run one after the other, and a send that starts
 * meanwhile waits and then sees the change, or the save sees the send. Answer
 * the request after this returns: only then is it saved.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';

type Table = 'filings' | 'abi_documents' | 'inbond_filings' | 'air_house_waybills';

/** `body` is the request: it may say which version the screen opened, and which browser tab it is. */
export async function editRecord<T>(table: Table, id: string, orgId: string, body: unknown, work: (db: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (db) => {
    await db.$queryRaw`SELECT set_config('app.editor', ${opened(body).editor ?? ''}, true)`;
    await db.$queryRaw`SELECT 1 FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid FOR UPDATE`;
    return work(db);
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
