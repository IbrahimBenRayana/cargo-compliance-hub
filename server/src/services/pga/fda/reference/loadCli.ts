/**
 * CLI: load known FDA product codes (docs/specs/fda-pga.md, Reference data).
 *
 *   npm run fda:load-reference -- --refusals <import_refusals.csv>
 *   npm run fda:load-reference -- --import-alert <importalert_NN.html> [--import-alert <file> ...]
 *   npm run fda:load-reference -- --filings
 *   add --dry-run to read and count without writing
 *
 * Files are what a person downloads from FDA: the Data Dashboard import
 * refusals "Download Dataset" CSV (weekly), and Import Alert pages saved
 * from accessdata.fda.gov/cms_ia. Nothing is fetched from FDA here. Merges
 * into fda_reference_product_codes; never deletes. Run weekly.
 */
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { readImportAlertPage, readRefusalCsv, type KnownCode, type KnownCodeSource } from './knownCodes.js';
import { codesFromFilings, loadKnownCodes } from './knownCodeStore.js';

const USAGE = 'usage: fda:load-reference -- [--refusals <csv>] [--import-alert <file>]... [--filings] [--dry-run]';

export function parseArgs(argv: string[]): { refusals: string[]; alerts: string[]; filings: boolean; dryRun: boolean } {
  const out = { refusals: [] as string[], alerts: [] as string[], filings: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--refusals' || a === '--import-alert') {
      const file = argv[++i];
      if (!file || file.startsWith('--')) throw new Error(`${a} needs a file\n${USAGE}`);
      (a === '--refusals' ? out.refusals : out.alerts).push(file);
    } else if (a === '--filings') out.filings = true;
    else if (a === '--dry-run') out.dryRun = true;
    else throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  if (!out.refusals.length && !out.alerts.length && !out.filings) throw new Error(USAGE);
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();
  const run = async (source: KnownCodeSource, label: string, codes: KnownCode[], note = '') => {
    if (args.dryRun) {
      console.log(`${label}: ${codes.length} codes${note} (dry run, nothing written)`);
      return;
    }
    const r = await loadKnownCodes(prisma, source, codes);
    console.log(`${label}: ${codes.length} codes${note}; ${r.added} new, ${r.updated} updated`);
  };
  try {
    for (const f of args.refusals) {
      const r = readRefusalCsv(readFileSync(f, 'utf8'));
      await run('fda-refusals', f, r.codes, ` from ${r.rows} rows (${r.skipped} without a valid code)`);
    }
    for (const f of args.alerts) {
      const r = readImportAlertPage(readFileSync(f, 'utf8'));
      if (r.codes.length === 0) console.warn(`${f}: no product lines found; is this an Import Alert page?`);
      await run('fda-import-alert', f, r.codes, r.published ? `, published ${r.published.toISOString().slice(0, 10)}` : '');
    }
    if (args.filings) await run('filings', 'accepted entries', await codesFromFilings(prisma));
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.match(/loadCli\.(ts|js)$/)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
