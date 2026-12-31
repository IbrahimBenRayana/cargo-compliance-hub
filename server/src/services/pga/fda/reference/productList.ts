/**
 * FDA's product codes as a list we can keep in the project.
 *
 * FDA's Product Code Builder API lists about three million codes. They are
 * every combination of a product (industry, class, product) with the
 * subclasses and process indicators its industry allows, except that some
 * classes take one subclass and process only (industry 52, classes B, D, E
 * and Y). So we keep the products and the letters, not the codes, and
 * `buildProductList` refuses to return a list that does not give back
 * exactly the codes FDA lists.
 */

export class ProductListError extends Error {}

type Cell = string | number | null;

/** The API's tables, as rows. Per industry where the API answers per industry. */
export interface PcbTables {
  /** INDID, INDDESC */
  industries: Cell[][];
  /** INDID, CLASSID, CLASSDESC */
  classes: Cell[][];
  /** INDID, PRODID, PRODDESC, CLASSCODE, GROUPCODE */
  products: Cell[][];
  /** INDID, SUBCLASSID, SUBCLASSCODE, SUBCLASSDESC */
  subclasses: Record<string, Cell[][]>;
  /** INDID, PICID, PICCODE, PICDESC */
  processes: Record<string, Cell[][]>;
  /** Every whole code of the industry. */
  codes: Record<string, string[]>;
}

/** Each entry is `key|name`, one line per entry in the file so a refresh shows as a readable change. */
export interface ProductListFile {
  /** The day the list was read from FDA. */
  readAt: string;
  /** How many whole codes the list stands for. */
  codes: number;
  /** `16|name` */
  industries: string[];
  /** `16A|name` */
  classes: string[];
  /** `16|E|name`: subclasses the industry allows. */
  subclasses: string[];
  /** `16|E|name`: process indicators the industry allows. */
  processes: string[];
  /** `52B|Y|Y`: classes that take one subclass and one process indicator only. */
  only: string[];
  /** `16A85|name|other name`: industry, class and product, with every name FDA gives it. */
  products: string[];
}

/** Rows of one API answer. FDA's code for success is 400, inside an HTTP 200. */
export function readPcbAnswer(body: string, path: string): Cell[][] {
  let answer: { MESSAGE?: string; RESULTCOUNT?: number; APIRETURNCODE?: number; RESULT?: { DATA?: Cell[][] } };
  try {
    answer = JSON.parse(body.trim());
  } catch {
    throw new ProductListError(`${path}: FDA's answer is not JSON.`);
  }
  const rows = answer.RESULT?.DATA;
  if (answer.APIRETURNCODE !== 400 || !rows) throw new ProductListError(`${path}: FDA answered ${answer.APIRETURNCODE} ${answer.MESSAGE ?? ''}`.trim());
  if (rows.length !== answer.RESULTCOUNT) throw new ProductListError(`${path}: FDA counted ${answer.RESULTCOUNT} rows and sent ${rows.length}.`);
  return rows;
}

function clean(value: Cell): string {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim().replace(/^\(52A only\) /, '');
  if (s.includes('|')) throw new ProductListError(`A name holds the separator: ${s}`);
  return s;
}

const or = (letters: string[]) => (letters.length ? letters : ['-']);

export function buildProductList(t: PcbTables, readAt: string): ProductListFile {
  const names = new Map<string, Set<string>>();
  for (const [ind, , name, cls, product] of t.products) {
    const key = `${ind}${cls}${product}`;
    if (!names.has(key)) names.set(key, new Set());
    names.get(key)!.add(clean(name));
  }
  const letters = (rows: Cell[][] | undefined) => (rows ?? []).map((r) => `${r[0]}|${r[2]}|${clean(r[3])}`).sort();
  const used = t.industries.map(([ind, name]) => ({ ind: String(ind), name: clean(name) }))
    .filter(({ ind }) => [...names.keys()].some((k) => k.startsWith(ind)))
    .sort((a, b) => a.ind.localeCompare(b.ind));

  // What is left out must have no codes, and what is kept must have been compared.
  const compared = new Set(used.map((u) => u.ind));
  for (const [ind, codes] of Object.entries(t.codes)) {
    if (codes.length && !compared.has(ind)) throw new ProductListError(`Industry ${ind}: FDA lists ${codes.length} codes and no products.`);
  }
  for (const key of names.keys()) {
    if (!compared.has(key.slice(0, 2))) throw new ProductListError(`Product ${key}: FDA's industry list has no ${key.slice(0, 2)}.`);
  }

  const only: string[] = [];
  let count = 0;
  for (const { ind } of used) {
    const subclasses = or((t.subclasses[ind] ?? []).map((r) => String(r[2])));
    const processes = or((t.processes[ind] ?? []).map((r) => String(r[2])));
    const pairs = new Map<string, Set<string>>();
    const listed = new Set(t.codes[ind] ?? []);
    for (const code of listed) {
      const cls = code.slice(0, 3);
      if (!pairs.has(cls)) pairs.set(cls, new Set());
      pairs.get(cls)!.add(code.slice(3, 5));
    }
    const composed = new Set<string>();
    for (const key of names.keys()) {
      if (!key.startsWith(ind)) continue;
      const cls = key.slice(0, 3);
      const held = pairs.get(cls);
      const single = held?.size === 1 && subclasses.length * processes.length > 1 ? [...held][0] : undefined;
      if (single && !only.includes(`${cls}|${single[0]}|${single[1]}`)) only.push(`${cls}|${single[0]}|${single[1]}`);
      for (const pair of single ? [single] : subclasses.flatMap((s) => processes.map((p) => s + p))) composed.add(`${cls}${pair}${key.slice(3)}`);
    }
    const missing = [...listed].filter((c) => !composed.has(c));
    const extra = [...composed].filter((c) => !listed.has(c));
    if (missing.length || extra.length) {
      throw new ProductListError(`Industry ${ind}: our list leaves out ${missing.length} of FDA's codes (${missing.slice(0, 3)}) and adds ${extra.length} (${extra.slice(0, 3)}).`);
    }
    count += listed.size;
  }

  return {
    readAt,
    codes: count,
    industries: used.map(({ ind, name }) => `${ind}|${name}`),
    classes: t.classes.map(([ind, cls, name]) => `${ind}${cls}|${clean(name)}`).filter((c) => [...names.keys()].some((k) => k.startsWith(c.slice(0, 3)))).sort(),
    subclasses: used.flatMap(({ ind }) => letters(t.subclasses[ind])),
    processes: used.flatMap(({ ind }) => letters(t.processes[ind])),
    only: only.sort(),
    products: [...names].map(([key, all]) => [key, ...all].join('|')).sort(),
  };
}
