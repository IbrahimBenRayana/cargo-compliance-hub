/**
 * Replaces the import refusals we hold with what FDA has now
 * (docs/specs/fda-pga.md, "Past refusals of a firm"). As a whole and in one
 * transaction, so corrections FDA makes to old rows arrive too, and a reader
 * never sees half of it.
 */
import { prisma } from '../../../../config/database.js';
import { env } from '../../../../config/env.js';
import { askFda, readRefusals, RefusalsError, type Ask } from './read.js';

const YEARS = 3;
/** Less than this part of what we hold: more likely a fault than FDA's doing. */
const LEAST = 0.8;

export interface Loaded { rows: number; /** Left out: no usable firm number, name, country or date. */ unusable: number; before: number; from: string; to: string }

export async function loadRefusals(opts: { ask?: Ask; now?: Date; pause?: number; gaps?: boolean } = {}): Promise<Loaded> {
  if (!opts.ask && !(env.FDA_DASHBOARD_USER && env.FDA_DASHBOARD_KEY)) throw new RefusalsError('Set FDA_DASHBOARD_USER and FDA_DASHBOARD_KEY (FDA OII Unified Logon, Data Dashboard API).');
  const now = opts.now ?? new Date();
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(Date.UTC(to.getUTCFullYear() - YEARS, to.getUTCMonth(), to.getUTCDate()));
  const { rows, unusable } = await readRefusals(opts.ask ?? askFda(env.FDA_DASHBOARD_USER, env.FDA_DASHBOARD_KEY), from, to, opts);
  return prisma.$transaction(async (db) => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('fda_import_refusals', 0))`;
    const before = await db.fdaImportRefusal.count();
    if (rows.length === 0 || rows.length < before * LEAST) throw new RefusalsError(`FDA gave ${rows.length} refusals and we hold ${before}: kept what we have.`);
    await db.fdaImportRefusal.deleteMany();
    for (let i = 0; i < rows.length; i += 4000) await db.fdaImportRefusal.createMany({ data: rows.slice(i, i + 4000) });
    return { rows: rows.length, unusable, before, from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  }, { maxWait: 30_000, timeout: 5 * 60_000 });
}
