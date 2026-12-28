/**
 * Which HTS lines each manufacturer on an ISF-10 made. CBP reads them from the
 * message: every SF40 belongs to the MF loop above it (ISF-8 Note 2), so a line
 * under the wrong manufacturer is a false statement. A filing says who made a
 * line on the line itself (`manufacturerIndex`) or in the manufacturer's
 * `items`; with several manufacturers and neither, nobody can know, and the
 * answer is an issue for the filer, never a guess.
 */
type Row = Record<string, unknown>;

export interface ManufacturerLines {
  /** For each manufacturer, the positions of its lines in `commodities`. */
  lines: number[][];
  issues: { field: string; message: string }[];
}

const row = (v: unknown): Row => (v && typeof v === 'object' ? (v as Row) : {});
const itemsOf = (m: unknown): Row[] => {
  const items = row(m).items;
  return Array.isArray(items) ? items.map(row) : [];
};
const hts = (r: Row) => String(r.htsCode ?? r.htsNumber ?? r['commodityHTS-6Number'] ?? '').replace(/\D/g, '');
const origin = (r: Row) => String(r.countryOfOrigin ?? '').trim().toUpperCase();
const sameLine = (a: Row, b: Row) => hts(a) === hts(b) && (!origin(a) || !origin(b) || origin(a) === origin(b));

export function manufacturerLines(manufacturers: unknown[], commodities: unknown[]): ManufacturerLines {
  const goods = commodities.map(row);
  const items = manufacturers.map(itemsOf);
  if (manufacturers.length === 1 && items[0].length === 0) return { lines: [goods.map((_, j) => j)], issues: [] };

  const issues: ManufacturerLines['issues'] = [];
  const several = manufacturers.length > 1;
  const nameOf = (i: number) => String(row(manufacturers[i]).name ?? '').trim() || `Manufacturer ${i + 1}`;

  const owners = goods.map((c, j) => {
    const index = several ? c.manufacturerIndex : undefined;
    const found = typeof index === 'number'
      ? (index >= 0 && index < manufacturers.length ? [index] : [])
      : items.flatMap((list, i) => (list.some((it) => sameLine(it, c)) ? [i] : []));
    if (found.length === 0) {
      issues.push({ field: `commodities[${j}].manufacturerIndex`, message: `Line ${j + 1} (HTS ${hts(c)}): choose which manufacturer made it.` });
    }
    return found;
  });

  items.forEach((list, i) => list.forEach((it, k) => {
    const at = goods.flatMap((c, j) => (sameLine(it, c) ? [j] : []));
    const field = `manufacturer[${i}].items[${k}]`;
    if (at.length === 0) {
      issues.push({ field, message: `HTS ${hts(it)} from ${origin(it) || 'an unknown origin'} is listed under ${nameOf(i)} but is not one of this ISF's lines.` });
    } else if (!at.some((j) => owners[j].includes(i))) {
      issues.push({ field, message: `HTS ${hts(it)} is listed under ${nameOf(i)}, but the line itself names another manufacturer.` });
    }
  }));

  const lines = manufacturers.map((_, i) => goods.flatMap((_c, j) => (owners[j].includes(i) ? [j] : [])));
  lines.forEach((own, i) => {
    if (own.length === 0) {
      issues.push({ field: `manufacturer[${i}].items`, message: `${nameOf(i)} has no HTS line. Choose the lines it made, or remove it.` });
    }
  });
  return { lines, issues };
}
