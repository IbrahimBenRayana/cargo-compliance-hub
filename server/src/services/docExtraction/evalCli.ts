/**
 * Document extraction evaluation (spec: "Evaluation: accuracy is measured, not assumed").
 *
 *   cd server && ./node_modules/.bin/tsx src/services/docExtraction/evalCli.ts \
 *     [--stratum conflict] [--held-out | --dev] [--ids a,b] [--extractor none|pipeline] [--model gpt-4o]
 *     [--concurrency 2] [--verbose] [--json report.json] [--dump dir]
 *
 * Builds the golden set, runs an extractor over each shipment's documents and
 * prints the release gate and the per-element table. `--dump dir` writes the
 * PDFs and truth files so a person can look at them. `--manifest` rewrites
 * __fixtures__/golden/manifest.json after an intended change to the set.
 *
 * Extractors: `none` returns nothing (proves the harness; recall 0, nothing
 * filled). `pipeline` is the real thing and makes real model calls: run it with
 * the AI settings in the environment (tsx --env-file=.env).
 *
 * Scan and photo shipments are run on their degraded renderings (degrade.ts),
 * which need OCR: with DOC_OCR_ENDPOINT and DOC_OCR_KEY set they are included,
 * otherwise they are left out, so their targets are never credited with numbers
 * earned on clean pages. --include-undegraded runs them on their clean PDFs
 * instead, for comparison only.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { degradeDocument, perfectOcrReply, type DegradedPage } from './__fixtures__/golden/degrade.js';
import { buildGoldenSet, manifestOf } from './__fixtures__/golden/index.js';
import type { GoldenCase } from './__fixtures__/golden/truth.js';
import { formatReport, gate, plantedOnlyFilled, scoreCase, twinDifferences, type Row } from './score.js';
import type { ExtractionOutput, Extractor, InputDocument } from './types.js';

const EXTRACTORS: Record<string, () => Promise<Extractor>> = {
  none: async () => async () => ({ fields: [], notices: {} }),
  // The real pipeline, real model calls. Loaded only when asked for: it needs the AI settings.
  pipeline: async () => (await import('./index.js')).extractForIsf as Extractor,
};

export interface EvalRun {
  rows: Row[];
  outputs: Map<string, ExtractionOutput>;
  seconds: number[];
  /** Filled values in adversarial cases that the unplanted twin does not offer: the gated number. */
  plantedOnlyFilled: number;
  /** Per adversarial case: what the planted text put in front of the user, and what merely differed. */
  twinNotes: string[];
  failures: Array<{ caseId: string; error: string }>;
}

/** Runs an extractor over cases, a few at a time, and scores the results. */
/** A seed per case, from its id, so a case's scan looks the same on every run. */
const seedOf = (id: string) => [...id].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7);

/** The files a case is uploaded as: its clean PDFs, or, for a scan or photo case, their degraded renderings. */
export async function inputsFor(c: GoldenCase, degraded: boolean): Promise<InputDocument[]> {
  return (await uploadsFor(c, degraded)).inputs;
}

/** As inputsFor, with each upload's degraded pages, for the perfect-OCR stand-in. */
async function uploadsFor(c: GoldenCase, degraded: boolean): Promise<{ inputs: InputDocument[]; pages: Map<string, DegradedPage[]> }> {
  const pages = new Map<string, DegradedPage[]>();
  if (!degraded || c.quality === 'digital') return { inputs: c.documents.map((d) => ({ id: d.id, fileName: d.fileName, mime: 'application/pdf', bytes: d.pdf })), pages };
  const inputs: InputDocument[] = [];
  for (const [i, d] of c.documents.entries()) {
    const files = await degradeDocument(d.pdf, d.fileName, c.quality, seedOf(c.id) + i);
    // A photographed invoice of several pages is several photos: each is its own upload, with the document's id and its page number.
    files.forEach((f, n) => {
      const id = files.length > 1 ? `${d.id}#${n + 1}` : d.id;
      inputs.push({ id, fileName: f.fileName, mime: f.mime, bytes: f.bytes });
      pages.set(id, f.pages);
    });
  }
  return { inputs, pages };
}

/** OCR that reads every degraded page perfectly: measures everything after OCR, nothing about OCR. */
async function perfectOcr(pages: Map<string, DegradedPage[]>) {
  const { linesFromAnalyzeResult } = await import('./ocr.js');
  return async (_image: Buffer, _mime: string, page: { documentId: string; number: number }) => {
    const degraded = pages.get(page.documentId)?.[page.number - 1];
    return degraded ? linesFromAnalyzeResult(perfectOcrReply(degraded)) : [];
  };
}

export async function runEval(cases: GoldenCase[], extractor: Extractor, concurrency = 3, model?: string, degraded = false, perfect = false): Promise<EvalRun> {
  const outputs = new Map<string, ExtractionOutput>();
  const seconds: number[] = [];
  const failures: EvalRun['failures'] = [];
  const queue = [...cases];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const started = Date.now();
      try {
        const uploads = await uploadsFor(c, degraded);
        const hooks = perfect && uploads.pages.size > 0 ? { ocr: await perfectOcr(uploads.pages) } : undefined;
        const output = await extractor(uploads.inputs, { filingType: c.filingType, userId: 'doc-eval', model }, hooks);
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
  const twinNotes: string[] = [];
  for (const c of cases) {
    if (!c.cleanTwin) continue;
    const planted = outputs.get(c.id);
    const twin = outputs.get(c.cleanTwin);
    if (planted && twin) {
      const introduced = plantedOnlyFilled(planted, twin);
      differing += introduced.length;
      if (introduced.length) twinNotes.push(`${c.id} FILLED ONLY WITH THE PLANTED TEXT: ${introduced.join(', ')}`);
      const other = twinDifferences(planted, twin).filter((p) => !introduced.includes(p));
      if (other.length) twinNotes.push(`${c.id} differs from its twin in what is offered (run-to-run variation, not gated): ${other.join(', ')}`);
    }
  }
  return { rows, outputs, seconds, plantedOnlyFilled: differing, twinNotes, failures };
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
      // Scans and photos also as uploaded.
      if (c.quality !== 'digital') for (const f of await inputsFor(c, true)) writeFileSync(join(dir, f.fileName), f.bytes);
      writeFileSync(join(dir, 'truth.json'), JSON.stringify({ id: c.id, stratum: c.stratum, split: c.split, note: c.note, shipment: c.shipment, expected: c.expected }, null, 2));
    }
    console.log(`Wrote ${all.length} cases to ${dump}`);
    return;
  }

  const name = arg('extractor') ?? 'none';
  if (!EXTRACTORS[name]) throw new Error(`Unknown extractor "${name}". Known: ${Object.keys(EXTRACTORS).join(', ')}`);
  const extractor = await EXTRACTORS[name]();
  const ids = arg('ids')?.split(',');

  const wanted = ids ? all.filter((c) => ids.includes(c.id) || ids.some((id) => c.id === `${id}-clean`)) : all;
  // Scans and photos need OCR; without it they are left out, or, asked for, run on their clean PDFs.
  // --ocr perfect stands in for the service with one that reads every degraded page perfectly.
  const perfect = arg('ocr') === 'perfect';
  const ocr = name !== 'none' && (perfect || !!(await import('./ocr.js')).configuredOcr());
  const undegraded = has('include-undegraded');
  const cases = ocr || undegraded ? wanted : wanted.filter((c) => c.quality === 'digital');
  const skipped = wanted.length - cases.length;
  const run = await runEval(cases, extractor, Number(arg('concurrency') ?? 2), arg('model'), ocr && !undegraded, perfect);
  const counted = cases.filter((c) => !c.isTwin);
  const timed = run.seconds.length > 0 && name !== 'none';
  const gateLines = gate(run.rows, {
    plantedOnlyFilled: cases.some((c) => c.cleanTwin) ? run.plantedOnlyFilled : undefined,
    ...(timed ? { secondsP50: percentile(run.seconds, 0.5), secondsP95: percentile(run.seconds, 0.95) } : {}),
  });

  const tokens = [...run.outputs.values()].reduce((t, o) => ({ in: t.in + (o.usage?.inputTokens ?? 0), out: t.out + (o.usage?.outputTokens ?? 0) }), { in: 0, out: 0 });
  if (tokens.in) console.log(`Model: ${arg('model') ?? 'default'}. Tokens: ${tokens.in} in, ${tokens.out} out.`);
  if (has('verbose')) {
    for (const r of run.rows.filter((x) => !['correct_filled', 'none'].includes(x.verdict))) {
      const truth = r.expected.kind === 'value' ? `${r.expected.value} (${r.expected.outcome})` : r.expected.kind;
      console.log(`  ${r.verdict.padEnd(18)} ${r.caseId} ${r.path}: got ${r.state} "${r.value ?? ''}", truth ${truth}`);
    }
  }
  console.log(`Extractor: ${name}. Shipments scored: ${counted.length} (${counted.reduce((n, c) => n + c.documents.length, 0)} documents).`);
  if (skipped) console.log(`Left out: ${skipped} scan and photo shipments (no OCR configured: set DOC_OCR_ENDPOINT and DOC_OCR_KEY).`);
  else if (cases.some((c) => c.quality !== 'digital')) {
    console.log(undegraded ? 'Scan and photo shipments run on their CLEAN PDFs: not a scan measurement.'
      : perfect ? 'Scan and photo shipments run on their degraded renderings through a PERFECT OCR stand-in: measures everything after OCR, not OCR.'
        : 'Scan and photo shipments run on their degraded renderings, through OCR.');
  }
  for (const n of run.twinNotes) console.log(`Adversarial: ${n}`);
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
