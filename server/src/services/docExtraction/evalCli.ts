/**
 * Document extraction evaluation (spec: "Evaluation: accuracy is measured, not assumed").
 *
 *   cd server && ./node_modules/.bin/tsx src/services/docExtraction/evalCli.ts \
 *     [--stratum conflict] [--held-out | --dev] [--extractor none] [--json report.json] [--dump dir]
 *
 * Builds the golden set, runs an extractor over each shipment's documents and
 * prints the release gate and the per-element table. `--dump dir` writes the
 * PDFs and truth files so a person can look at them. `--manifest` rewrites
 * __fixtures__/golden/manifest.json after an intended change to the set.
 *
 * Extractors: `none` returns nothing (proves the harness; recall 0, nothing
 * filled). The real pipeline registers itself here when it exists.
 *
 * Only the digital rendering of each document exists so far. Scan and photo
 * shipments are left out of a run unless --include-undegraded is given, so
 * their targets are never credited with numbers earned on clean pages.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGoldenSet, manifestOf } from './__fixtures__/golden/index.js';
import type { GoldenCase } from './__fixtures__/golden/truth.js';
import { formatReport, gate, scoreCase, twinDifferences, type Row } from './score.js';
import type { ExtractionOutput, Extractor } from './types.js';

const EXTRACTORS: Record<string, Extractor> = {
  none: async () => ({ fields: [], notices: {} }),
};

export interface EvalRun {
  rows: Row[];
  outputs: Map<string, ExtractionOutput>;
  seconds: number[];
  twinDifferences: number;
  failures: Array<{ caseId: string; error: string }>;
}

/** Runs an extractor over cases, a few at a time, and scores the results. */
export async function runEval(cases: GoldenCase[], extractor: Extractor, concurrency = 3): Promise<EvalRun> {
  const outputs = new Map<string, ExtractionOutput>();
  const seconds: number[] = [];
  const failures: EvalRun['failures'] = [];
  const queue = [...cases];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const started = Date.now();
      try {
        const output = await extractor(
          c.documents.map((d) => ({ id: d.id, fileName: d.fileName, mime: 'application/pdf', bytes: d.pdf })),
          { filingType: c.filingType },
        );
        outputs.set(c.id, output);
        seconds.push((Date.now() - started) / 1000);
      } catch (err) {
        failures.push({ caseId: c.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }));

  // Twins are run for comparison only; a failed case scores as "nothing offered".
  const rows = cases.filter((c) => !c.isTwin).flatMap((c) => scoreCase(c, outputs.get(c.id) ?? { fields: [], notices: {} }));
  let differing = 0;
  for (const c of cases) {
    if (!c.cleanTwin) continue;
    const planted = outputs.get(c.id);
    const twin = outputs.get(c.cleanTwin);
    if (planted && twin) differing += twinDifferences(planted, twin).length;
  }
  return { rows, outputs, seconds, twinDifferences: differing, failures };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
}

async function main(argv: string[]): Promise<void> {
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? undefined : argv[i + 1];
  };
  const has = (name: string) => argv.includes(`--${name}`);
  const here = dirname(fileURLToPath(import.meta.url));

  const all = await buildGoldenSet({ stratum: arg('stratum'), split: has('held-out') ? 'held_out' : has('dev') ? 'dev' : undefined });

  if (has('manifest')) {
    const path = join(here, '__fixtures__/golden/manifest.json');
    writeFileSync(path, `${JSON.stringify(manifestOf(await buildGoldenSet()), null, 2)}\n`);
    console.log(`Wrote ${path}`);
    return;
  }

  const dump = arg('dump');
  if (dump) {
    for (const c of all) {
      const dir = join(dump, c.id);
      mkdirSync(dir, { recursive: true });
      for (const d of c.documents) writeFileSync(join(dir, d.fileName), d.pdf);
      writeFileSync(join(dir, 'truth.json'), JSON.stringify({ id: c.id, stratum: c.stratum, split: c.split, note: c.note, shipment: c.shipment, expected: c.expected }, null, 2));
    }
    console.log(`Wrote ${all.length} cases to ${dump}`);
    return;
  }

  const name = arg('extractor') ?? 'none';
  const extractor = EXTRACTORS[name];
  if (!extractor) throw new Error(`Unknown extractor "${name}". Known: ${Object.keys(EXTRACTORS).join(', ')}`);

  const cases = has('include-undegraded') ? all : all.filter((c) => c.quality === 'digital');
  const skipped = all.length - cases.length;
  const run = await runEval(cases, extractor);
  const counted = cases.filter((c) => !c.isTwin);
  const timed = run.seconds.length > 0 && name !== 'none';
  const gateLines = gate(run.rows, {
    twinDifferences: cases.some((c) => c.cleanTwin) ? run.twinDifferences : undefined,
    ...(timed ? { secondsP50: percentile(run.seconds, 0.5), secondsP95: percentile(run.seconds, 0.95) } : {}),
  });

  console.log(`Extractor: ${name}. Shipments scored: ${counted.length} (${counted.reduce((n, c) => n + c.documents.length, 0)} documents).`);
  if (skipped) console.log(`Left out: ${skipped} scan and photo shipments (only their clean rendering exists so far).`);
  if (run.failures.length) console.log(`FAILED to run: ${run.failures.map((f) => `${f.caseId} (${f.error})`).join('; ')}`);
  console.log('');
  console.log(formatReport(run.rows, gateLines));

  const json = arg('json');
  if (json) writeFileSync(json, JSON.stringify({ extractor: name, gate: gateLines, rows: run.rows, failures: run.failures }, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
