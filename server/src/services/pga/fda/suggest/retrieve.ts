/**
 * Step 2 of FDA product code suggestions (docs/specs/fda-pga.md, "AI
 * suggestions"): candidate codes come from our known-code table only, and
 * only from the industries SG Table 4-1 allows for the line's program and
 * processing. The model never sees, and so can never suggest, a code outside
 * that pool. Scoring is plain word overlap weighted by rarity, on FDA's own
 * wording for each code.
 */
import type { PrismaClient } from '@prisma/client';
import { FDA_COMMODITIES, allowedIndustryCodes } from '../../../../data/fda/commodities.js';
import { FDA_INDUSTRY_NAMES } from '../../../../data/fda/industries.js';

export interface KnownCodeRow {
  code: string;
  description: string;
}

/** Industries a line may use: the program and processing's, or every processing of the program when none is chosen yet. */
export function industriesFor(program: string, processing?: string): string[] {
  if (processing) return allowedIndustryCodes(program, processing) ?? [];
  return [...new Set(FDA_COMMODITIES.filter((r) => r.program === program).flatMap((r) => r.industryCodes))].sort();
}

const STOP = new Set([
  'and', 'or', 'with', 'without', 'of', 'the', 'for', 'in', 'not', 'nec', 'other', 'than', 'a', 'an', 'to', 'as',
  'by', 'on', 'from', 'pcs', 'pc', 'ctn', 'ctns', 'carton', 'cartons', 'kg', 'kgs', 'g', 'lb', 'lbs', 'ml', 'oz',
  'pack', 'packs', 'box', 'boxes', 'bag', 'bags', 'case', 'cases', 'unit', 'units', 'qty',
]);

/** Lower-case word stems: a crude plural strip is enough for FDA's short code wording. */
export function terms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.endsWith('ies') && w.length > 4 ? `${w.slice(0, -3)}y` : w.endsWith('s') && !w.endsWith('ss') && w.length > 3 ? w.slice(0, -1) : w));
}

export interface Candidate extends KnownCodeRow {
  score: number;
}

/**
 * The best `limit` candidates for the query phrases, plus up to `prefixLimit`
 * codes under each industry-and-class prefix the model named (so a code whose
 * FDA wording shares no word with the invoice can still be reached).
 */
export function rankCandidates(
  pool: KnownCodeRow[],
  queries: string[],
  opts: { prefixes?: string[]; industries?: string[]; limit?: number; prefixLimit?: number; perIndustry?: number } = {},
): Candidate[] {
  const limit = opts.limit ?? 40;
  // A code's words are FDA's wording for it plus its industry's name ("Spices, Flavors and Salts").
  const docs = pool.map((r) => ({ r, t: new Set(terms(`${r.description} ${FDA_INDUSTRY_NAMES[r.code.slice(0, 2)] ?? ''}`)) }));
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.t) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = (t: string) => Math.log(1 + docs.length / (df.get(t) ?? docs.length));
  const wanted = [...new Set(queries.flatMap(terms))];
  const scored = docs
    .map(({ r, t }) => ({ ...r, score: wanted.reduce((s, w) => s + (t.has(w) ? idf(w) : 0), 0) }))
    .sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
  const out = scored.filter((c) => c.score > 0).slice(0, limit);
  const have = new Set(out.map((c) => c.code));
  // The best matches inside each industry the model named, so one busy
  // industry cannot crowd out the right one.
  for (const ind of opts.industries ?? []) {
    for (const c of scored.filter((x) => x.score > 0 && x.code.startsWith(ind) && !have.has(x.code)).slice(0, opts.perIndustry ?? 12)) {
      out.push(c);
      have.add(c.code);
    }
  }
  // FDA files a product its list does not name under the class's "not
  // elsewhere classified" code (product 99): offer it for every class the
  // best matches fall in, and for every class the model named.
  const classes = [...new Set([...out.slice(0, 15).map((c) => c.code.slice(0, 3)), ...(opts.prefixes ?? [])])];
  for (const c of scored) {
    if (c.code.endsWith('99') && classes.includes(c.code.slice(0, 3)) && !have.has(c.code)) {
      out.push(c);
      have.add(c.code);
    }
  }
  for (const p of opts.prefixes ?? []) {
    const extra = scored.filter((c) => c.code.startsWith(p) && !have.has(c.code)).slice(0, opts.prefixLimit ?? 8);
    for (const c of extra) {
      out.push(c);
      have.add(c.code);
    }
  }
  return out;
}

// The known-code list changes weekly; a process keeps each industry set ten minutes.
const cache = new Map<string, { at: number; rows: KnownCodeRow[] }>();
const TTL_MS = 10 * 60_000;

export async function knownCodesIn(db: Pick<PrismaClient, 'fdaReferenceProductCode'>, industries: string[]): Promise<KnownCodeRow[]> {
  const key = [...industries].sort().join(',');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const rows = (
    await db.fdaReferenceProductCode.findMany({
      where: { industry: { in: industries }, description: { not: null } },
      select: { code: true, description: true },
    })
  ).map((r) => ({ code: r.code, description: r.description ?? '' }));
  cache.set(key, { at: Date.now(), rows });
  return rows;
}

export function clearKnownCodeCache(): void {
  cache.clear();
}
