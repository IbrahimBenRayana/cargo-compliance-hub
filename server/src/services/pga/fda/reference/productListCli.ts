/**
 * CLI: read FDA's product code list from its Product Code Builder API into
 * server/src/data/fda/productCodeList.generated.json (docs/specs/fda-pga.md,
 * Reference data).
 *
 *   FDA_PCB_USER=... FDA_PCB_KEY=... npm run fda:refresh-product-list
 *
 * Run by a person, then committed: the change is reviewed like any other and
 * no server needs the key. Writes nothing unless the list gives back exactly
 * the codes FDA lists. The key is never printed.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildProductList, ProductListError, readPcbAnswer, type PcbTables, type ProductListFile } from './productList.js';

const BASE = 'https://www.accessdata.fda.gov/rest/pcbapi/v1';
const FILE = new URL('../../../../data/fda/productCodeList.generated.json', import.meta.url);

async function read(path: string, headers: Record<string, string>): Promise<ReturnType<typeof readPcbAnswer>> {
  for (let attempt = 1; ; attempt++) {
    try {
      // FDA caches answers by address, errors too, so every request has its own signature.
      const res = await fetch(`${BASE}${path}?signature=${Date.now()}${Math.floor(Math.random() * 1e6)}`, { headers, signal: AbortSignal.timeout(90_000) });
      if (!res.ok) throw new ProductListError(`${path}: HTTP ${res.status}`);
      return readPcbAnswer(await res.text(), path);
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function main(): Promise<void> {
  const { FDA_PCB_USER: user, FDA_PCB_KEY: key } = process.env;
  if (!user || !key) throw new ProductListError('Set FDA_PCB_USER and FDA_PCB_KEY (FDA OII Unified Logon, Product Code Builder API).');
  const headers = { 'Authorization-User': user, 'Authorization-Key': key };
  const tables: PcbTables = {
    industries: await read('/industry', headers), classes: await read('/class', headers), products: await read('/product', headers),
    subclasses: {}, processes: {}, codes: {},
  };
  const queue = tables.industries.map((r) => String(r[0]));
  const worker = async () => {
    for (let ind = queue.shift(); ind; ind = queue.shift()) {
      tables.subclasses[ind] = await read(`/industrysubclass/${ind}`, headers);
      tables.processes[ind] = await read(`/industrypic/${ind}`, headers);
      tables.codes[ind] = (await read(`/productcodeindustry/${ind}`, headers)).map((r) => String(r[0]));
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  const list = buildProductList(tables, new Date().toISOString().slice(0, 10));
  let before: ProductListFile | undefined;
  try {
    before = JSON.parse(readFileSync(FILE, 'utf8')) as ProductListFile;
  } catch {
    before = undefined;
  }
  writeFileSync(FILE, `${JSON.stringify(list, null, 1)}\n`);
  const held = new Set(before?.products.map((p) => p.slice(0, 5)));
  const now = new Set(list.products.map((p) => p.slice(0, 5)));
  console.log(`${list.products.length} products, ${list.codes} codes, read ${list.readAt}.`);
  if (before) console.log(`${[...now].filter((p) => !held.has(p)).length} products new, ${[...held].filter((p) => !now.has(p)).length} gone since ${before.readAt}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
