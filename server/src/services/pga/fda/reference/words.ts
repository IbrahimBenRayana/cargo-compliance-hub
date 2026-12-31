/** The words of a description or of FDA's name for a product, as both are compared. */
const STOP = new Set([
  'and', 'or', 'with', 'without', 'of', 'the', 'for', 'in', 'not', 'nec', 'other', 'than', 'a', 'an', 'to', 'as',
  'by', 'on', 'from', 'pcs', 'pc', 'ctn', 'ctns', 'carton', 'cartons', 'kg', 'kgs', 'g', 'lb', 'lbs', 'ml', 'oz',
  'pack', 'packs', 'box', 'boxes', 'bag', 'bags', 'case', 'cases', 'unit', 'units', 'qty',
]);

/** Lower-case word stems: a crude plural strip is enough for FDA's short code wording. */
export function terms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.endsWith('ies') && w.length > 4 ? `${w.slice(0, -3)}y` : w.endsWith('s') && !w.endsWith('ss') && w.length > 3 ? w.slice(0, -1) : w));
}
