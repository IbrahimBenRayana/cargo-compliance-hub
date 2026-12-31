/**
 * Builds the FDA suggestion golden set (docs/specs/fda-pga.md, "Evaluation")
 * from saved Import Alert pages, where FDA itself states each product's code:
 *
 *   02 D - - 02  Rice, Plain (White or Polished) Processed (Packaged)
 *   Date Published: 08/31/2022
 *   Desc: Basmati Rice
 *
 * Each row is the firm's description ("Basmati Rice") with FDA's code as the
 * truth. Rows whose description only repeats FDA's wording for the code are
 * dropped (they test lookup, not understanding). Firm names and addresses are
 * never read. Rows are spread over programs and codes, then split by a hash
 * of the row: 25% development, 75% held out.
 *
 *   tsx src/services/pga/fda/suggest/goldenCli.ts --vague vague60.json pages/*.html > goldenSet.json
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { FDA_COMMODITIES } from '../../../../data/fda/commodities.js';
import { normalizeProductCode, pageText, parseFdaDate } from '../reference/knownCodes.js';
import { terms } from '../reference/words.js';

export interface GoldenRow {
  id: string;
  split: 'dev' | 'heldout';
  description: string;
  code: string;
  program: string;
  source: string;
  sourceDate?: string;
  /**
   * Other codes a reviewing broker judged also right for this description
   * (Import Alert codes are what the importer declared, not always the best
   * code). Set only by a human review, never by us after seeing a result.
   */
  alsoAccept?: string[];
  reviewedBy?: string;
}

export interface VagueRow {
  id: string;
  split: 'dev' | 'heldout';
  description: string;
  program: string;
  missing: string;
}

const ALERT_LINE = /^[\s_*]*(\d{2})\s*([A-Z0-9])\s*([A-Z-])\s*([A-Z-])\s*([A-Z0-9]{2})[\s_*]+([A-Za-z(].*?)\s*$/;
const DESC = /^\s*Desc\s*:\s*(.+?)\s*$/i;
const ALERT_NO = /Import Alert\s*#?\s*(\d{2}-\d{2,3})/i;
const PUBLISHED = /Published Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;

/** Program a code's industry belongs to, in the order version 1 programs come first. */
export function programOf(code: string): string | undefined {
  const industry = code.slice(0, 2);
  for (const p of ['FOO', 'COS', 'DEV', 'RAD', 'DRU', 'VME', 'BIO', 'TOB']) {
    if (FDA_COMMODITIES.some((r) => r.program === p && r.industryCodes.includes(industry))) return p;
  }
  return undefined;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const splitOf = (key: string): 'dev' | 'heldout' => (parseInt(hash(key).slice(0, 8), 16) % 4 === 0 ? 'dev' : 'heldout');

/** True when the description adds nothing to FDA's own wording for the code. */
export function onlyRepeatsCode(desc: string, codeWording: string): boolean {
  const d = terms(desc);
  const c = new Set(terms(codeWording));
  return d.length === 0 || d.every((t) => c.has(t));
}

/** (description, code) pairs on one Import Alert page. */
export function readAlertDescriptions(page: string): { alert?: string; published?: string; rows: Array<{ description: string; code: string; codeWording: string }> } {
  const text = pageText(page);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rows: Array<{ description: string; code: string; codeWording: string }> = [];
  let current: { code: string; wording: string } | undefined;
  for (const line of lines) {
    const m = ALERT_LINE.exec(line);
    if (m) {
      const code = normalizeProductCode(m.slice(1, 6).join(''));
      current = code ? { code, wording: m[6] } : undefined;
      continue;
    }
    const d = DESC.exec(line);
    if (d && current) {
      const description = d[1].replace(/\s+/g, ' ').trim();
      if (description.length >= 3 && description.length <= 200 && !/^(n\/?a|none|see above)$/i.test(description)) {
        rows.push({ description, code: current.code, codeWording: current.wording });
      }
      current = undefined;
    }
  }
  const published = parseFdaDate(PUBLISHED.exec(text)?.[1])?.toISOString().slice(0, 10);
  return { alert: ALERT_NO.exec(text)?.[1], published, rows };
}

/** Targets per program (spec: food at least 200; cosmetics, RAD, devices 50 each; drugs 25). */
export const TARGETS: Record<string, number> = { FOO: 225, COS: 50, DEV: 50, RAD: 50, DRU: 25 };

/**
 * Picks rows per program, one per code first (breadth), then a second per
 * code, in a stable hash order, until the target is met.
 */
export function selectRows(all: Omit<GoldenRow, 'id' | 'split'>[], targets = TARGETS): GoldenRow[] {
  const seen = new Set<string>();
  const unique = all.filter((r) => {
    const k = `${r.code}|${r.description.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const out: GoldenRow[] = [];
  for (const [program, target] of Object.entries(targets)) {
    const rows = unique.filter((r) => r.program === program).sort((a, b) => hash(a.code + a.description).localeCompare(hash(b.code + b.description)));
    const taken: typeof rows = [];
    for (let round = 0; round < 3 && taken.length < target; round++) {
      const perCode = new Map<string, number>();
      for (const r of taken) perCode.set(r.code, (perCode.get(r.code) ?? 0) + 1);
      for (const r of rows) {
        if (taken.length >= target) break;
        if (taken.includes(r) || (perCode.get(r.code) ?? 0) > round) continue;
        taken.push(r);
        perCode.set(r.code, (perCode.get(r.code) ?? 0) + 1);
      }
    }
    for (const r of taken) {
      const id = hash(`${r.code}|${r.description}`).slice(0, 12);
      out.push({ id, split: splitOf(id), ...r });
    }
  }
  return out;
}

const VAGUE_PROGRAM: Record<string, string> = { food: 'FOO', cosmetics: 'COS', devices: 'DEV', radiation: 'RAD', unknown: 'FOO' };

function main(): void {
  const args = process.argv.slice(2);
  const vi = args.indexOf('--vague');
  const vagueFile = vi >= 0 ? args.splice(vi, 2)[1] : undefined;
  const all: Omit<GoldenRow, 'id' | 'split'>[] = [];
  let dropped = 0;
  for (const f of args) {
    const page = readAlertDescriptions(readFileSync(f, 'utf8'));
    for (const r of page.rows) {
      const program = programOf(r.code);
      if (!program || onlyRepeatsCode(r.description, r.codeWording)) {
        dropped++;
        continue;
      }
      all.push({ description: r.description, code: r.code, program, source: `FDA Import Alert ${page.alert ?? basename(f)}`, sourceDate: page.published });
    }
  }
  const rows = selectRows(all);
  const vague: VagueRow[] = vagueFile
    ? (JSON.parse(readFileSync(vagueFile, 'utf8')) as { items: Array<{ description: string; area: string; missing: string }> }).items.map((v) => {
      const id = hash(`vague|${v.description}`).slice(0, 12);
      return { id, split: splitOf(id), description: v.description, program: VAGUE_PROGRAM[v.area] ?? 'FOO', missing: v.missing };
    })
    : [];
  const count = (xs: Array<{ program: string; split: string }>) =>
    Object.fromEntries([...new Set(xs.map((x) => x.program))].map((p) => [p, { dev: xs.filter((x) => x.program === p && x.split === 'dev').length, heldout: xs.filter((x) => x.program === p && x.split === 'heldout').length }]));
  process.stderr.write(`${all.length} usable rows (${dropped} dropped), selected ${JSON.stringify(count(rows))}, vague ${JSON.stringify(count(vague))}\n`);
  process.stdout.write(`${JSON.stringify({
    version: 'golden-1',
    built: new Date().toISOString().slice(0, 10),
    note: 'Import Alert half only. The blind invoice-style half coded in FDA\'s Product Code Builder (spec Q10) is still to come.',
    rows,
    vague,
  }, null, 1)}\n`);
}

if (process.argv[1]?.endsWith('goldenCli.ts')) main();
