/**
 * FDA's product code list, read from its Product Code Builder API by
 * `npm run fda:refresh-product-list` (services/pga/fda/reference/productList.ts
 * says how the file stands for all of FDA's codes). Lookups only; the words
 * search is services/pga/fda/reference/productSearch.ts.
 */
import list from './productCodeList.generated.json' with { type: 'json' };
import { FDA_PRODUCT_CODE_PATTERN } from './productCode.js';

export interface FdaCodeChoice {
  code: string;
  name: string;
}

export interface FdaListedProduct {
  industry: string;
  industryName: string;
  classCode: string;
  /** Empty for devices, whose class letter has no meaning of its own. */
  className: string;
  /** Last two characters of the code. */
  product: string;
  /** Every name FDA gives the product. */
  names: string[];
}

export interface FdaCodeDetail extends FdaListedProduct {
  /** FDA lists the whole code, its two middle letters included. */
  listed: boolean;
  subclassName: string | null;
  processName: string | null;
  /** What the two middle letters say in this industry: FDA uses them for packaging, a drug's form, a flavor... */
  subclassLabel: string;
  processLabel: string;
  /** What the two middle letters may be; empty where FDA uses none ("-"). */
  subclasses: FdaCodeChoice[];
  processes: FdaCodeChoice[];
}

export const PRODUCT_LIST_READ_AT: string = list.readAt;

interface Index {
  products: Map<string, FdaListedProduct>;
  subclasses: Map<string, FdaCodeChoice[]>;
  processes: Map<string, FdaCodeChoice[]>;
  only: Map<string, { subclass: string; process: string }>;
}

function choices(lines: string[]): Map<string, FdaCodeChoice[]> {
  const out = new Map<string, FdaCodeChoice[]>();
  for (const line of lines) {
    const [industry, code, name] = line.split('|');
    // FDA lists process "1" for live animals; PG02 takes a letter or "-" (SG Table 9-7).
    if (!/^[A-Z]$/.test(code)) continue;
    out.set(industry, [...(out.get(industry) ?? []), { code, name }]);
  }
  return out;
}

/** Our words for what FDA's subclass and process names are about, by industry. */
function labels(industry: string): { subclassLabel: string; processLabel: string } {
  if (industry === '52') return { subclassLabel: 'Kind of ware', processLabel: 'Material' };
  if (industry === '53') return { subclassLabel: 'Form', processLabel: 'Process' };
  if (industry === '98') return { subclassLabel: 'Flavor', processLabel: 'Use' };
  if (industry === '68') return { subclassLabel: 'Type', processLabel: 'Sterility' };
  if (industry === '69' || (industry >= '54' && industry <= '66')) return { subclassLabel: 'Type', processLabel: 'Form' };
  return { subclassLabel: 'Packaging', processLabel: 'How it is processed' };
}

let held: Index | undefined;

function index(): Index {
  if (held) return held;
  const named = (lines: string[]) => new Map(lines.map((l) => l.split('|') as [string, string]));
  const industries = named(list.industries);
  const classes = named(list.classes.filter((c) => !c.endsWith('|Portion of device code')));
  held = {
    products: new Map(list.products.map((line) => {
      const [key, ...names] = line.split('|');
      return [key, {
        industry: key.slice(0, 2), industryName: industries.get(key.slice(0, 2)) ?? '',
        classCode: key[2], className: classes.get(key.slice(0, 3)) ?? '', product: key.slice(3), names,
      }];
    })),
    subclasses: choices(list.subclasses),
    processes: choices(list.processes),
    only: new Map(list.only.map((line) => {
      const [cls, subclass, process] = line.split('|');
      return [cls, { subclass, process }];
    })),
  };
  return held;
}

export function listedProducts(): FdaListedProduct[] {
  return [...index().products.values()];
}

/** The code in FDA's words, with what its middle letters may be. Null when FDA lists no such product. */
export function describeProductCode(code: string): FdaCodeDetail | null {
  if (!FDA_PRODUCT_CODE_PATTERN.test(code)) return null;
  const { products, subclasses, processes, only } = index();
  const product = products.get(code.slice(0, 3) + code.slice(5));
  if (!product) return null;
  const single = only.get(code.slice(0, 3));
  const allowed = (all: FdaCodeChoice[] | undefined, one: string | undefined) => (all ?? []).filter((c) => !one || c.code === one);
  const subs = allowed(subclasses.get(product.industry), single?.subclass);
  const procs = allowed(processes.get(product.industry), single?.process);
  const nameOf = (all: FdaCodeChoice[], letter: string) => all.find((c) => c.code === letter)?.name ?? null;
  const fits = (all: FdaCodeChoice[], letter: string) => (all.length ? nameOf(all, letter) !== null : letter === '-');
  return {
    ...product,
    listed: fits(subs, code[3]) && fits(procs, code[4]),
    subclassName: nameOf(subs, code[3]),
    processName: nameOf(procs, code[4]),
    ...labels(product.industry),
    subclasses: subs,
    processes: procs,
  };
}

export function isListedProductCode(code: string): boolean {
  return describeProductCode(code)?.listed ?? false;
}

/** "Tuna · Metal · Commercially Sterile" */
export function productCodeName(code: string): string | null {
  const d = describeProductCode(code);
  return d && [d.names[0], d.subclassName, d.processName].filter(Boolean).join(' · ');
}
