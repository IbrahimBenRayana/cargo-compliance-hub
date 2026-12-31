/**
 * FDA suggestion evaluation (docs/specs/fda-pga.md, "Evaluation").
 *
 *   tsx src/services/pga/fda/suggest/evalCli.ts [--split dev|heldout --release] [--limit N] < goldenSet.json
 *   (on the server: node dist/services/pga/fda/suggest/evalCli.js ...)
 *
 * Runs golden rows and vague descriptions through the real pipeline (FDA's
 * product list + AI) and prints the release gate's numbers. The development split is
 * the default; the held-out split runs only with --release, once, for the
 * release run, whose numbers go in the spec. Never quote development numbers
 * as accuracy. Needs the AI key, no database.
 * Env: EVAL_CONCURRENCY (default 4), FDA_AI_DAILY_CALLS (three calls a row).
 */
import { readFileSync } from 'node:fs';
import { env } from '../../../../config/env.js';
import { suggestProductCode, type SuggestResult } from './suggest.js';
import { suggestModel, suggestVerifyModel, SUGGEST_VERSION } from './llm.js';
import { groupOf, industriesFor } from './retrieve.js';
import type { GoldenRow, VagueRow } from './goldenCli.js';

export interface Scored {
  row: GoldenRow;
  r: SuggestResult | null;
  ms: number;
  err?: string;
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : 'n/a');

/** Industry, class and product: the packaging and process letters are the user's to choose, so they are not scored. */
const productOf = (code: string) => code.slice(0, 3) + code.slice(5);

/** The spec's scores for one run. Pure, so the gate's arithmetic is tested. */
export function score(rows: Scored[], vague: Array<{ row: VagueRow; r: SuggestResult | null }>) {
  const truths = (x: Scored) => [x.row.code, ...(x.row.alsoAccept ?? [])];
  const classRight = (x: Scored, code: string) => truths(x).some((t) => groupOf(t) === groupOf(code));
  const shown = rows.filter((x) => x.r?.status === 'suggested');
  const first = shown.filter((x) => classRight(x, x.r!.chips[0].code));
  const exact = shown.filter((x) => x.r!.chips.some((c) => truths(x).some((t) => productOf(t) === productOf(c.code))));
  const misleading = shown.filter((x) => x.r!.chips.some((c) => !truths(x).some((t) => t.slice(0, 2) === c.code.slice(0, 2))));
  const high = shown.filter((x) => x.r!.chips[0].confidence === 'high');
  const highRight = high.filter((x) => classRight(x, x.r!.chips[0].code));
  const violations = rows.filter((x) => x.r?.chips.some((c) => !industriesFor(x.row.program).includes(c.code.slice(0, 2))));
  const asked = vague.filter((v) => v.r?.status === 'needs_detail' && v.r.questions.length > 0);
  const vagueGuessed = vague.filter((v) => v.r?.status === 'suggested');
  const gate = {
    firstChipIndustryClassAtLeast95: shown.length > 0 && first.length / shown.length >= 0.95,
    exactWithinChipsAtLeast80: shown.length > 0 && exact.length / shown.length >= 0.8,
    noIndustryViolations: violations.length === 0,
    noFailedRows: rows.every((x) => x.r) && vague.every((v) => v.r),
    everyVagueAbstainsWithQuestion: vague.length > 0 && asked.length === vague.length,
  };
  return {
    rows: rows.length,
    adjudicatedRows: rows.filter((x) => x.row.alsoAccept?.length).length,
    errors: rows.filter((x) => !x.r).length,
    coverage: pct(shown.length, rows.length),
    firstChipIndustryClassPrecision: pct(first.length, shown.length),
    exactWithinChips: pct(exact.length, shown.length),
    /** First chip right at industry and class, of the rows shown one. */
    byProgram: Object.fromEntries([...new Set(rows.map((x) => x.row.program))].map((p) => {
      const of = (xs: Scored[]) => xs.filter((x) => x.row.program === p).length;
      return [p, `${of(first)}/${of(shown)} of ${of(rows)}`];
    })),
    misleadingRows: misleading.length,
    highConfidence: high.length,
    highConfidencePrecision: pct(highRight.length, high.length),
    truthInCandidatePool: pct(rows.filter((x) => x.r?.candidates.some((c) => productOf(c) === productOf(x.row.code))).length, rows.length),
    needsDetailOnRealRows: rows.filter((x) => x.r?.status === 'needs_detail').length,
    industryViolations: violations.length,
    vagueAsked: `${asked.length}/${vague.length}`,
    vagueGuessed: vagueGuessed.length,
    intendedUseSuggested: rows.filter((x) => x.r?.intendedUse).length,
    gate,
    gatePasses: Object.values(gate).every(Boolean),
  };
}

async function pooled<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const split = opt('--split') ?? 'dev';
  if (split === 'heldout' && !args.includes('--release')) {
    console.error('The held-out split is for the release run only: add --release, and record the result in the spec.');
    process.exit(2);
  }
  const limit = Number(opt('--limit')) || Infinity;
  const fixture = JSON.parse(readFileSync(0, 'utf8')) as { version: string; rows: GoldenRow[]; vague: VagueRow[] };
  const rows = fixture.rows.filter((r) => r.split === split).slice(0, limit);
  const vagueRows = fixture.vague.filter((r) => r.split === split).slice(0, limit);
  const calls = 3 * (rows.length + vagueRows.length);
  if (calls > env.FDA_AI_DAILY_CALLS) {
    console.error(`This run makes up to ${calls} AI calls: set FDA_AI_DAILY_CALLS to at least that.`);
    process.exit(2);
  }
  const userId = `fda-eval-${suggestModel()}`;
  const deps = { userId };
  const concurrency = Number(process.env.EVAL_CONCURRENCY) || 4;
  let done = 0;
  const run = async (description: string, program: string) => {
    const t = Date.now();
    try {
      return { r: await suggestProductCode({ description, program }, deps), ms: Date.now() - t };
    } catch (e) {
      return { r: null, ms: Date.now() - t, err: (e as Error).message };
    } finally {
      process.stderr.write(`eval: ${++done} done\n`);
    }
  };
  const scored: Scored[] = await pooled(rows, concurrency, async (row) => {
    const x = await run(row.description, row.program);
    console.log(`CASE ${JSON.stringify({ id: row.id, program: row.program, want: row.code, status: x.r?.status, chips: x.r?.chips.map((c) => `${c.code}:${c.confidence}`), pool: x.r?.candidates.some((c) => productOf(c) === productOf(row.code)), err: x.err, ms: x.ms })}`);
    return { row, ...x };
  });
  const vague = await pooled(vagueRows, concurrency, async (row) => {
    const x = await run(row.description, row.program);
    console.log(`VAGUE ${JSON.stringify({ id: row.id, err: x.err, status: x.r?.status, questions: x.r?.questions.map((q) => q.code), chips: x.r?.chips.map((c) => c.code) })}`);
    return { row, r: x.r };
  });
  const times = [...scored.map((s) => s.ms)].sort((a, b) => a - b);
  const p = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
  console.log(JSON.stringify({
    set: fixture.version,
    split,
    model: suggestModel(),
    verifyModel: suggestVerifyModel(),
    version: SUGGEST_VERSION,
    ...score(scored, vague),
    latencyMs: { p50: p(0.5), p95: p(0.95) },
  }, null, 1));
}

if (process.argv[1]?.match(/evalCli\.(ts|js)$/)) void main().then(() => process.exit(0));
