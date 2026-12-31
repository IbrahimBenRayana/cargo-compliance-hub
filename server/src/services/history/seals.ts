/**
 * Shows whether the history of who did what (audit_logs) was changed. The
 * database refuses that already; this finds it when somebody went around it
 * (docs/specs/activity-history.md).
 *
 * A seal is the hash of the seal before it and of the rows with its number.
 * Rows are sealed some time after they are written, so that no send waits for
 * another. A row that a slow transaction commits late is simply in a later
 * seal. What nobody can see here: a change of a row that is not sealed yet,
 * and a rewrite of every later seal as well. For the second, compare the last
 * hash with the one in an off-site backup.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { tellStaff } from '../cbp/failingMessages.js';

const SETTLED_AFTER = '10 minutes';
const ROWS = 5000;
/** A row this much older than a seal it is not in was not there when that seal was made. */
const TOO_LATE = '2 hours';
const SEALS_AT_ONCE = 200;
/** What the first seal follows. */
export const START = '0'.repeat(64);

/** Everything in a row except its seal, the same on every server and in every time zone. */
const content = Prisma.sql`jsonb_build_array(seq, id, org_id, user_id, actor_name, via, api_key_id, action, entity_type, entity_id, old_value, new_value, ip_address, user_agent, extract(epoch FROM created_at)::text)::text`;
const hashOf = (previous: Prisma.Sql) => Prisma.sql`encode(sha256(convert_to(${previous} || string_agg(${content}, E'\n' ORDER BY seq), 'UTF8')), 'hex')`;

/** Seals what is there, up to a limit; the number of rows it took. */
export async function sealHistory(): Promise<number> {
  return prisma.$transaction(async (tx) => {
    // One at a time: a seal names the one before it.
    await tx.$executeRaw`LOCK TABLE audit_seals IN SHARE ROW EXCLUSIVE MODE`;
    const last = await tx.auditSeal.findFirst({ orderBy: { id: 'desc' } });
    const id = (last?.id ?? 0) + 1;
    const rowCount = await tx.$executeRaw`
      UPDATE audit_logs SET seal_id = ${id} WHERE id IN (
        SELECT id FROM audit_logs WHERE seal_id IS NULL AND created_at < now() - ${SETTLED_AFTER}::interval ORDER BY seq LIMIT ${ROWS})`;
    if (rowCount === 0) return 0;
    const previousHash = last?.hash ?? START;
    const [{ hash }] = await tx.$queryRaw<[{ hash: string }]>`SELECT ${hashOf(Prisma.sql`${previousHash}::text`)} AS hash FROM audit_logs WHERE seal_id = ${id}`;
    await tx.auditSeal.create({ data: { id, previousHash, hash, rowCount } });
    return rowCount;
  }, { timeout: 60_000 });
}

/** What does not fit, in words for our staff. Empty when all is well. Of one moment: a seal made meanwhile would look like one too many. */
export const checkHistory = (): Promise<string[]> => prisma.$transaction(check, { isolationLevel: 'RepeatableRead', timeout: 300_000 });

async function check(tx: Prisma.TransactionClient): Promise<string[]> {
  const wrong: string[] = [];
  let before: { id: number; hash: string; row_count: number; sealed_at: Date | null } = { id: 0, hash: START, row_count: 0, sealed_at: null };
  for (;;) {
    const seals = await tx.$queryRaw<Array<{ id: number; previous_hash: string; hash: string; row_count: number; sealed_at: Date; rows_now: number; hash_now: string | null; oldest: Date | null }>>`
      SELECT s.id, s.previous_hash, s.hash, s.row_count, s.sealed_at, r.rows_now, r.hash_now, r.oldest + ${TOO_LATE}::interval AS oldest
      FROM (SELECT * FROM audit_seals WHERE id > ${before.id} ORDER BY id LIMIT ${SEALS_AT_ONCE}) AS s
      CROSS JOIN LATERAL (SELECT count(*)::int AS rows_now, ${hashOf(Prisma.sql`s.previous_hash`)} AS hash_now, min(created_at) AS oldest FROM audit_logs WHERE seal_id = s.id) AS r
      ORDER BY s.id`;
    for (const s of seals) {
      if (s.id !== before.id + 1) wrong.push(`Seal ${before.id + 1} is missing.`);
      else if (s.previous_hash !== before.hash) wrong.push(`Seal ${s.id} does not follow seal ${before.id}: one of the two was replaced.`);
      if (s.rows_now !== s.row_count) wrong.push(`Seal ${s.id} covers ${s.row_count} rows, and there are ${s.rows_now} now.`);
      else if (s.hash_now !== s.hash) wrong.push(`A row under seal ${s.id} was changed.`);
      // A full seal leaves rows for the next one; any other took all there was.
      if (before.sealed_at && before.row_count < ROWS && s.oldest && s.oldest < before.sealed_at) wrong.push(`Seal ${s.id} has a row that is older than seal ${before.id}: it was added later, with an earlier time.`);
      before = s;
    }
    if (seals.length < SEALS_AT_ONCE) break;
  }
  const [{ lost }] = await tx.$queryRaw<[{ lost: number }]>`SELECT count(*)::int AS lost FROM audit_logs WHERE seal_id > ${before.id}`;
  if (lost > 0) wrong.push(`${lost} rows have a seal that is not there: the last seals were removed.`);
  return wrong;
}

/** Every day until it is explained. */
export async function checkHistoryAndTell(): Promise<void> {
  const wrong = await checkHistory();
  if (wrong.length === 0) return;
  logger.error({ wrong: wrong.slice(0, 20) }, '[History] The history of who did what does not fit its seals');
  const told = await tellStaff('The history of who did what was changed', 'Rows of audit_logs do not fit their seals. Nobody should have changed them. Compare with the off-site backup and find out who had access to the database.', wrong.slice(0, 50));
  if (!told) throw new Error('The history does not fit its seals, and our staff could not be told by email');
}
