/**
 * Step 2 of FDA product code suggestions (docs/specs/fda-pga.md, "AI
 * suggestions"): the products the model may choose from. They come from FDA's
 * own product list only, and only from the industries SG Table 4-1 allows for
 * the line's program and processing. The model never sees, and so can never
 * suggest, anything outside them. A product is found by its words, or by its
 * FDA class, which the model picks from FDA's own class names: "tooth paste"
 * shares no word with "Dentifrices", but it plainly is "Oral Hygiene Prod".
 */
import { FDA_COMMODITIES, allowedIndustryCodes } from '../../../../data/fda/commodities.js';
import { describeProductCode, isListedProductCode, listedProducts, type FdaListedProduct } from '../../../../data/fda/productCodeList.js';
import { searchByWords } from '../reference/productSearch.js';
import { terms } from '../reference/words.js';

export interface Candidate {
  /** With "-" for the two middle letters, which say packaging and process: those are the user's to choose. */
  code: string;
  /** The product takes no middle letters, so the code is whole as it is. */
  complete: boolean;
  product: FdaListedProduct;
}

/** Industries a line may use: the program and processing's, or every processing of the program when none is chosen yet. */
export function industriesFor(program: string, processing?: string): string[] {
  if (processing) return allowedIndustryCodes(program, processing) ?? [];
  return [...new Set(FDA_COMMODITIES.filter((r) => r.program === program).flatMap((r) => r.industryCodes))].sort();
}

/** What two codes must share to say the same kind of goods: FDA's class, or the product itself where the class letter names nothing (devices, radiation products). */
export function groupOf(code: string): string {
  return describeProductCode(code)?.className ? code.slice(0, 3) : code.slice(0, 3) + code.slice(5);
}

/** Words that say how goods come, not what they are. */
const SAYS_NOTHING = new Set(terms(
  'product item good article material device set kit gift assorted assortment various misc sample food brand quality grade ' +
  'frozen fresh chilled dried dry canned whole bulk fillet block piece tin can jar bottle btl tub packet pkt drum pallet sack roll cs ct mt ton',
));

/**
 * True when `code` is the rest of its class ("Cheese, N.E.C.") and the line says no more than the class does
 * ("CHEESE 200 CTNS"). Such a code is for goods FDA has no product for, not for goods the line does not name.
 */
export function saysOnlyTheGroup(description: string, code: string): boolean {
  const d = describeProductCode(code);
  if (!d || d.product !== '99') return false;
  const group = new Set(terms(`${d.industryName} ${d.className ?? ''} ${d.names[0]}`));
  return terms(description).every((w) => /^\d/.test(w) || SAYS_NOTHING.has(w) || group.has(w));
}

/** FDA's classes in these industries, one industry a line. Device classes have no names, so they are left out. */
export function classListFor(industries: string[]): string {
  const lines = new Map<string, Map<string, string>>();
  for (const p of listedProducts()) {
    if (!p.className || !industries.includes(p.industry)) continue;
    const line = `${p.industry} ${p.industryName}`;
    if (!lines.has(line)) lines.set(line, new Map());
    lines.get(line)!.set(p.industry + p.classCode, p.className);
  }
  return [...lines].map(([line, classes]) => `${line}: ${[...classes].map(([code, name]) => `${code} ${name}`).join('; ')}`).join('\n');
}

const FIRST_QUERY = 15;
const PER_QUERY = 6;
const PER_INDUSTRY = 8;
/** The likeliest classes are shown whole, and any class this small; another one by its best matches. */
const LIKELIEST = 2;
const SMALL_CLASS = 25;

/** `queries`: the line's own words first, then search phrases. `classes` and `named`: the model's guesses, checked here. */
export function findCandidates(line: { queries: string[]; industries: string[]; classes?: string[]; named?: string[] }): Candidate[] {
  const { queries, industries } = line;
  const found = new Map<string, Candidate>();
  const add = (products: FdaListedProduct[]) => {
    for (const product of products) {
      const code = `${product.industry}${product.classCode}--${product.product}`;
      if (!found.has(code)) found.set(code, { code, complete: isListedProductCode(code), product });
    }
  };

  // Each phrase gets places of its own, so one busy word cannot crowd out the rest.
  queries.forEach((q, i) => add(searchByWords(q, industries, i ? PER_QUERY : FIRST_QUERY)));
  const all = queries.join(' ');
  for (const industry of (line.named ?? []).filter((i) => industries.includes(i))) add(searchByWords(all, [industry], PER_INDUSTRY));

  (line.classes ?? []).filter((c) => industries.includes(c.slice(0, 2))).forEach((key, i) => {
    const inClass = (p: FdaListedProduct) => p.industry + p.classCode === key;
    const whole = listedProducts().filter(inClass);
    // Best matches first, under the name that matched.
    add(searchByWords(all, [key.slice(0, 2)], Infinity).filter(inClass).slice(0, i < LIKELIEST ? Infinity : SMALL_CLASS));
    // FDA files a product its list does not name under the class's "not elsewhere classified" product.
    add(i < LIKELIEST || whole.length <= SMALL_CLASS ? whole : whole.filter((p) => p.product === '99'));
  });
  return [...found.values()];
}

/** The candidates under their class, "16A Fish (Fishery/Seafood Products)", one product a line. Says so where a class is not shown whole. */
export function listByClass(candidates: Candidate[]): string {
  const groups = new Map<string, Candidate[]>();
  for (const c of candidates) {
    const key = c.product.className ? c.code.slice(0, 3) : c.product.industry;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups].map(([key, shown]) => {
    const { className, industryName } = shown[0].product;
    const total = listedProducts().filter((p) => (p.industry + p.classCode).startsWith(key)).length;
    const part = shown.length < total ? ` (${shown.length} of ${total} products shown)` : '';
    return [
      `${key} ${className ? `${className} (${industryName})` : industryName}${part}`,
      ...shown.map(({ code, product }) => `  ${code} | ${product.names.slice(0, 2).join(' / ').slice(0, 200)}`),
    ].join('\n');
  }).join('\n');
}
