/**
 * What FDA refused of a firm before (docs/specs/fda-pga.md, "Past refusals of
 * a firm"): by FDA's number for it, else by its name in its country. Said to
 * the filer, never a reason to hold a filing.
 */
import { z } from 'zod';
import { prisma } from '../../../../config/database.js';
import type { Actor, Answer } from '../../../clients/clients.js';
import { nameKey, plainFei } from './read.js';

/** A firm as a line has it, half filled in or wrong too: one of them does not keep the others from an answer. */
const loose = z.unknown().transform((v) => (typeof v === 'string' ? v.slice(0, 300) : ''));
export const firmsSchema = z.object({
  firms: z.array(z.object({ name: loose, country: loose, fei: loose, partyId: z.string().uuid().optional().catch(undefined) })).max(5000),
});
export type FirmToCheck = z.output<typeof firmsSchema>['firms'][number];

const fei = z.string().transform(plainFei).pipe(z.string().regex(/^\d{1,10}$/));
export const notSameSchema = z.object({ feis: z.array(fei).min(1).max(500).transform((list) => [...new Set(list)].sort()) });

/** The firms FDA holds under one name that are named on the screen. */
const NAMED = 3;
const PRODUCTS = 3;

export interface PastRefusals {
  match: 'number' | 'name';
  /** Entries, not lines. */
  shipments: number;
  latest: string;
  /** What was refused last. */
  products: string[];
  /** The first few firms FDA knows by this number or name, last refused first. */
  knownAs: { fei: string; name: string; city: string | null }[];
  /** FDA's numbers for all of them. */
  feis: string[];
  /** All of them were said not to be this firm. */
  dismissed: boolean;
}

interface Row { fei: string; firmName: string; nameKey: string; city: string | null; country: string; product: string | null; refusedOn: Date; entry: string }
const iso = (d: Date) => d.toISOString().slice(0, 10);
const first = <T>(list: T[], most: number) => [...new Set(list)].slice(0, most);

function summary(match: PastRefusals['match'], rows: Row[], dismissed: boolean): PastRefusals {
  const byFei = new Map<string, Row>();
  for (const r of rows) if (!byFei.has(r.fei)) byFei.set(r.fei, r);
  return {
    match, dismissed,
    shipments: new Set(rows.map((r) => r.entry)).size,
    latest: iso(rows[0].refusedOn),
    products: first(rows.flatMap((r) => r.product ?? []), PRODUCTS),
    knownAs: [...byFei.values()].slice(0, NAMED).map((r) => ({ fei: r.fei, name: r.firmName, city: r.city })),
    feis: [...byFei.keys()],
  };
}

/** One answer for each firm, in the order asked; null without refusals. `since` and `upTo`: the refusals we hold. */
export async function pastRefusals(actor: Actor, firms: FirmToCheck[]): Promise<{ since: string | null; upTo: string | null; firms: (PastRefusals | null)[] }> {
  const asked = firms.map((f) => ({ fei: fei.safeParse(f.fei).data, key: nameKey(f.name), country: f.country.trim().toUpperCase(), partyId: f.partyId }));
  const feis = [...new Set(asked.flatMap((f) => f.fei ?? []))];
  const names = [...new Map(asked.filter((f) => f.key && f.country).map((f) => [`${f.country} ${f.key}`, f])).values()];
  const partyIds = [...new Set(asked.flatMap((f) => f.partyId ?? []))];
  const [held, rows, notSame] = await Promise.all([
    prisma.fdaImportRefusal.aggregate({ _min: { refusedOn: true }, _max: { refusedOn: true } }),
    feis.length + names.length === 0 ? [] : prisma.$queryRaw<Row[]>`
      WITH found AS (
        SELECT id FROM fda_import_refusals WHERE fei = ANY(${feis})
        UNION
        SELECT r.id FROM unnest(${names.map((f) => f.key)}::text[], ${names.map((f) => f.country)}::text[]) AS n(key, country)
        JOIN fda_import_refusals r ON r.name_key = n.key AND r.country = n.country)
      SELECT fei, firm_name AS "firmName", name_key AS "nameKey", city, country, product, refused_on AS "refusedOn", entry
      FROM found JOIN fda_import_refusals USING (id)
      ORDER BY refused_on DESC, id DESC`,
    partyIds.length === 0 ? [] : prisma.pgaPartyNotSame.findMany({ where: { orgId: actor.orgId, partyId: { in: partyIds } }, select: { partyId: true, fei: true } }),
  ]);
  const group = (keyOf: (r: Row) => string) => {
    const groups = new Map<string, Row[]>();
    for (const r of rows) { const [k, g] = [keyOf(r), groups.get(keyOf(r))]; if (g) g.push(r); else groups.set(k, [r]); }
    return groups;
  };
  const [byFei, byName] = [group((r) => r.fei), group((r) => `${r.country} ${r.nameKey}`)];
  const said = new Set(notSame.map((s) => `${s.partyId} ${s.fei}`));
  return {
    since: held._min.refusedOn && iso(held._min.refusedOn), upTo: held._max.refusedOn && iso(held._max.refusedOn),
    firms: asked.map((f) => {
      const own = f.fei && byFei.get(f.fei);
      if (own) return summary('number', own, false);
      const same = f.key ? byName.get(`${f.country} ${f.key}`) : undefined;
      if (!same) return null;
      const left = same.filter((r) => !said.has(`${f.partyId} ${r.fei}`));
      return left.length > 0 ? summary('name', left, false) : summary('name', same, true);
    }),
  };
}

const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Party not found' } };

/** The user knows that a saved firm is not the one FDA holds by these numbers. */
export async function sayNotSame(actor: Actor, partyId: string, feis: string[]): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const party = await db.pgaParty.findFirst({ where: { id: partyId, orgId: actor.orgId, deletedAt: null }, select: { name: true } });
    if (!party) return NOT_FOUND;
    const { count } = await db.pgaPartyNotSame.createMany({ data: feis.map((f) => ({ partyId, orgId: actor.orgId, fei: f, saidBy: actor.id })), skipDuplicates: true });
    if (count > 0) await db.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, via: 'APP', action: 'pga_party.not_same_firm', entityType: 'pga_party', entityId: partyId, newValue: { name: party.name, feis } } });
    return { httpStatus: 200, body: { ok: true } };
  });
}

export async function undoNotSame(actor: Actor, partyId: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const party = await db.pgaParty.findFirst({ where: { id: partyId, orgId: actor.orgId, deletedAt: null }, select: { name: true } });
    if (!party) return NOT_FOUND;
    const feis = (await db.pgaPartyNotSame.findMany({ where: { partyId, orgId: actor.orgId }, orderBy: { fei: 'asc' } })).map((s) => s.fei);
    if (feis.length > 0) {
      await db.pgaPartyNotSame.deleteMany({ where: { partyId, orgId: actor.orgId } });
      await db.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, via: 'APP', action: 'pga_party.not_same_firm_undone', entityType: 'pga_party', entityId: partyId, newValue: { name: party.name, feis } } });
    }
    return { httpStatus: 200, body: { ok: true } };
  });
}
