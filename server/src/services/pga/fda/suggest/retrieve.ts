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
import { isListedProductCode, listedProducts, type FdaListedProduct } from '../../../../data/fda/productCodeList.js';
import { searchFdaProducts } from '../reference/productSearch.js';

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
/** A class this small is shown whole; a larger one by its best matches. */
const WHOLE_CLASS = 25;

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
  queries.forEach((q, i) => add(searchFdaProducts(q, industries, i ? PER_QUERY : FIRST_QUERY)));
  const all = queries.join(' ');
  for (const industry of (line.named ?? []).filter((i) => industries.includes(i))) add(searchFdaProducts(all, [industry], PER_INDUSTRY));

  for (const key of (line.classes ?? []).filter((c) => industries.includes(c.slice(0, 2)))) {
    const inClass = (p: FdaListedProduct) => p.industry + p.classCode === key;
    const whole = listedProducts().filter(inClass);
    add(searchFdaProducts(all, [key.slice(0, 2)], Infinity).filter(inClass).slice(0, WHOLE_CLASS));
    // FDA files a product its list does not name under the class's "not elsewhere classified" product.
    add(whole.length <= WHOLE_CLASS ? whole : whole.filter((p) => p.product === '99'));
  }
  return [...found.values()];
}
