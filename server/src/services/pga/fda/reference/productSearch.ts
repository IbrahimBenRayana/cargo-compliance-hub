/**
 * Finding a product in FDA's list by words or by the start of its code, for
 * the wizard's product code picker. The two middle letters (subclass and
 * process indicator) are the user's to choose afterwards, so results are
 * products, not whole codes.
 */
import { listedProducts, type FdaListedProduct } from '../../../../data/fda/productCodeList.js';
import { terms } from './words.js';

interface Doc {
  product: FdaListedProduct;
  /** Each name's own words, and those FDA puts in brackets to explain it: "Tuna (Albacore, Yellowfin, ...)". */
  names: Array<{ own: string[]; explained: string[] }>;
  /** Words of the class and industry. */
  around: Set<string>;
}

let docs: Doc[] | undefined;
const weight = new Map<string, number>();
/** Which products (by place in `docs`) use a word in one of their names. */
const usedBy = new Map<string, number[]>();

/** Words are weighed by how few products use them: "tuna" says more than "product". */
function load(): Doc[] {
  if (docs) return docs;
  docs = listedProducts().map((product) => ({
    product,
    names: product.names.map((n) => ({ own: terms(n.replace(/\([^)]*\)?/g, ' ')), explained: terms((n.match(/\([^)]*\)?/g) ?? []).join(' ')) })),
    around: new Set(terms(`${product.className} ${product.industryName}`)),
  }));
  const uses = new Map<string, number>();
  for (const d of docs) for (const w of new Set([...d.names.flatMap((n) => [...n.own, ...n.explained]), ...d.around])) uses.set(w, (uses.get(w) ?? 0) + 1);
  for (const [w, n] of uses) weight.set(w, Math.log(1 + docs.length / n));
  docs.forEach((d, i) => {
    for (const w of new Set(d.names.flatMap((n) => [...n.own, ...n.explained]))) {
      if (!usedBy.has(w)) usedBy.set(w, []);
      usedBy.get(w)!.push(i);
    }
  });
  return docs;
}

/** Words about packaging and process, which the code's middle letters say: they help a match, never lead it. */
const LATER = new Set(terms('canned tinned jarred bottled packaged fresh frozen chilled refrigerated raw dried dry cooked pasteurized sterile'));

/** The start of a code: "16", "16A", "16A--45". Null for words, even those that open with a number ("16 bean soup"). */
export function readCodePrefix(q: string): string | null {
  if (/\s[A-Z]{4,}(\s|$)/i.test(q)) return null;
  const code = q.toUpperCase().replace(/\s+/g, '');
  return /^\d{2}([A-Z0-9]([A-Z-]{0,2}|[A-Z-]{2}[A-Z0-9]{1,2}))?$/.test(code) ? code : null;
}

export function searchFdaProducts(q: string, industries: string[] | null, limit: number): FdaListedProduct[] {
  const code = readCodePrefix(q);
  if (code) {
    return load()
      .filter((d) => !industries || industries.includes(d.product.industry))
      .filter(({ product: p }) => `${p.industry}${p.classCode}`.startsWith(code.slice(0, 3)) && p.product.startsWith(code.slice(5)))
      .slice(0, limit)
      .map((d) => d.product);
  }
  return searchByWords(q, industries, limit);
}

/** The same for text that is never a code, such as an invoice line ("24 TEA BAGS"). */
export function searchByWords(q: string, industries: string[] | null, limit: number): FdaListedProduct[] {
  const all = load();
  const wanted = [...new Set(terms(q))];
  if (!wanted.length) return [];
  const worth = new Map(wanted.map((w) => [w, (weight.get(w) ?? Infinity) * (LATER.has(w) ? 0.2 : 1)]));
  /** A whole word counts in full; the start of one counts less, for a word still being typed. */
  const value = (word: string, words: Iterable<string>) => {
    let best = 0;
    for (const w of words) {
      if (w === word) return worth.get(word)!;
      if (word.length > 2 && w.startsWith(word)) best = Math.max(best, 0.5 * Math.min(weight.get(w)!, worth.get(word)!));
    }
    return best;
  };
  const found: Array<{ product: FdaListedProduct; score: number }> = [];
  const matching = new Set<number>();
  for (const [w, places] of usedBy) if (wanted.some((x) => w === x || (x.length > 2 && w.startsWith(x)))) for (const i of places) matching.add(i);
  for (const i of [...matching].sort((a, b) => a - b)) {
    const d = all[i];
    if (industries && !industries.includes(d.product.industry)) continue;
    let score = 0;
    let at = 0;
    d.names.forEach(({ own, explained }, i) => {
      const hit = wanted.reduce((s, w) => s + Math.max(value(w, own), 0.6 * value(w, explained)), 0);
      // Between equal matches the shorter name is the plainer product.
      const s = hit && hit - 0.1 * own.length;
      if (s > score) [score, at] = [s, i];
    });
    if (!score) continue;
    score += 0.3 * wanted.reduce((s, w) => s + value(w, d.around), 0);
    const { names } = d.product;
    found.push({ product: at ? { ...d.product, names: [names[at], ...names.filter((_, i) => i !== at)] } : d.product, score });
  }
  return found.sort((a, b) => b.score - a.score).slice(0, limit).map((f) => f.product);
}
