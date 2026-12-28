/**
 * Reporting units: what the tariff asks for, as CBP's codes.
 *
 * The 50-record's unit codes must match the HTS number's own units exactly
 * (Entry Summary Create/Update ESF-96/97; ACE F441/F442), and a tariff with
 * two units needs both quantities (F443). USITC publishes the units as text
 * ('No.', 'doz.', 'Cu kg'); CBP takes the codes in ACE Appendix B, Units of
 * Measure. Only texts with one clear Appendix B code are mapped: for anything
 * else ('t adw', 'doses') the filer types the code, and nothing is guessed.
 */

export interface HtsUnit {
  /** ACE Appendix B code, e.g. 'KG'. */
  code: string;
  /** For people: "quantity in kilograms". */
  name: string;
}
export type HtsUnits = HtsUnit[];
/** By 10-digit HTS number; null when the units are not known. */
export type HtsUnitsMap = Map<string, HtsUnits | null>;

const UNIT_NAMES: Record<string, string> = {
  KG: 'kilograms', G: 'grams', T: 'metric tons', CAR: 'carats', NO: 'number', PCS: 'pieces', DOZ: 'dozens', DPC: 'dozen pieces',
  PRS: 'pairs', DPR: 'dozen pairs', GR: 'gross', GRL: 'gross lines', HUN: 'hundreds', K: 'thousands', M: 'meters', LNM: 'linear meters',
  KM: 'thousand meters', FBM: 'fiber meters', CM2: 'square centimeters', M2: 'square meters', M3: 'cubic meters', KM3: 'thousand cubic meters', SQ: 'squares',
  L: 'liters', PFL: 'proof liters', BBL: 'barrels', W: 'watts', GBQ: 'gigabecquerels', JWL: 'number of jewels',
  CKG: 'content kilograms', CGM: 'content grams', CTN: 'content metric tons', CYK: 'clean yield kilograms',
};

const USITC_TO_CBP: Record<string, string> = {
  kg: 'KG', g: 'G', t: 'T', carat: 'CAR', no: 'NO', pcs: 'PCS', doz: 'DOZ', 'dz pcs': 'DPC', prs: 'PRS', 'doz. prs': 'DPR',
  gross: 'GR', 'gr.lines': 'GRL', hundreds: 'HUN', thousands: 'K', m: 'M', 'lin. m': 'LNM', 'thousand m': 'KM', 'fiber m': 'FBM',
  cm2: 'CM2', m2: 'M2', m3: 'M3', 'thousand m3': 'KM3', square: 'SQ', liters: 'L', 'pf.liters': 'PFL', bbl: 'BBL', w: 'W', gbq: 'GBQ', jwls: 'JWL',
  // Content of cocoa/milk solids: CERT took CKG on 1806.90.
  'kg cmsc': 'CKG', 'cy kg': 'CYK',
};
/** 'Cu kg', 'Au g', 'Sn t': the weight of the named element in the goods. */
const CONTENT = /^(?:Ag|Au|Co|Cr|Cr2O3|Cu|Ir|Mg|Mn|Mo|NH3|NaOH|Ni|Os|Pb|Pd|Pt|Rh|Ru|Sb|Si|Sn|V|V2O5|W|Zn) (kg|g|t)$/;
const CONTENT_CODE: Record<string, string> = { kg: 'CKG', g: 'CGM', t: 'CTN' };

function cbpCode(usitc: string): string | null {
  const text = usitc.trim().replace(/²/g, '2').replace(/³/g, '3');
  const content = CONTENT.exec(text);
  if (content) return CONTENT_CODE[content[1]];
  return USITC_TO_CBP[text.toLowerCase().replace(/\.$/, '')] ?? null;
}

/** A tariff's units in CBP codes, or null when any of them is not certain. */
export function cbpUnits(usitcUnits: string[]): HtsUnits | null {
  // 16 lines of the 2026 edition print both units in one cell.
  const texts = usitcUnits.flatMap((u) => u.split(' and ')).filter((u) => u.trim() !== '');
  if (texts.length === 0 || texts.length > 2) return null;
  const codes = texts.map(cbpCode);
  return codes.every((c): c is string => c !== null) ? codes.map((code) => ({ code, name: UNIT_NAMES[code] })) : null;
}

export interface HtsUnitsReader {
  findMany(args: { where: { htsNumber: { in: string[] } }; select: { htsNumber: true; units: true } }): Promise<Array<{ htsNumber: string; units: string[] }>>;
}

const digits = (hts: string) => hts.replace(/\D/g, '');

/** Units for each HTS number: its own row, or its 8-digit row when it has none. */
export async function loadHtsUnits(reader: HtsUnitsReader, htsNumbers: string[]): Promise<HtsUnitsMap> {
  const wanted = [...new Set(htsNumbers.map(digits).filter((n) => n.length === 10))];
  if (wanted.length === 0) return new Map();
  const rows = await reader.findMany({
    where: { htsNumber: { in: [...new Set(wanted.flatMap((n) => [n, n.slice(0, 8)]))] } },
    select: { htsNumber: true, units: true },
  });
  const byNumber = new Map(rows.map((r) => [r.htsNumber, r.units]));
  return new Map(wanted.map((n) => [n, cbpUnits(byNumber.get(n) ?? byNumber.get(n.slice(0, 8)) ?? [])]));
}

export interface LineQuantities {
  /** In the tariff's order; `code` is absent only when nobody has said it. */
  quantities: Array<{ code?: string; hundredths: number }>;
  /** Why the line cannot be sent as it is. */
  problems: string[];
}

/** "500", "1,250.5", "500 KG" */
function parseQuantity(raw: string): { hundredths: number; code?: string } | null {
  const m = /^(\d+|\d{1,3}(?:,\d{3})+)(\.\d+)?\s*([A-Z][A-Z0-9]{0,2})?$/.exec(raw.trim().toUpperCase());
  return m ? { hundredths: Math.round(Number(m[1].replace(/,/g, '') + (m[2] ?? '')) * 100), ...(m[3] && { code: m[3] }) } : null;
}

/** A line's typed quantities against its tariff's units (null = not known). */
export function lineQuantities(item: { htsNumber: string; quantity1?: string; quantity2?: string }, units: HtsUnits | null): LineQuantities {
  const problems: string[] = [];
  const quantities: LineQuantities['quantities'] = [];
  const say = (u: HtsUnit) => `${u.name} (${u.code})`;
  const typed = [item.quantity1, item.quantity2].map((q) => q?.trim() ?? '');

  typed.forEach((raw, i) => {
    const unit = units?.[i];
    if (raw === '') {
      if (i === 0) problems.push('the quantity is missing.');
      else if (unit) problems.push(`HTS ${item.htsNumber} needs a second quantity, in ${say(unit)}.`);
      return;
    }
    if (units && !unit) {
      problems.push(`HTS ${item.htsNumber} takes one quantity, in ${say(units[0])}. Clear the second one.`);
      return;
    }
    const parsed = parseQuantity(raw);
    if (!parsed) {
      problems.push(`"${raw}" is not a quantity. Type a number, for example 500.`);
      return;
    }
    if (unit && parsed.code && parsed.code !== unit.code) {
      problems.push(`HTS ${item.htsNumber} asks for the quantity in ${say(unit)}, not ${parsed.code}.`);
      return;
    }
    if (unit && !parsed.code) {
      // It may have been typed for another unit, so it is never relabelled.
      problems.push(`the quantity "${raw}" has no unit. HTS ${item.htsNumber} is reported in ${say(unit)}. If it is in ${unit.name}, write "${raw} ${unit.code}".`);
    }
    if (!unit && !parsed.code) {
      problems.push(`we have no reporting unit for HTS ${item.htsNumber}. Type CBP's unit code after the quantity, for example 500 KG.`);
    }
    // Without a readable first quantity the second must not take its place.
    if (i === 1 && quantities.length === 0) return;
    quantities.push({ hundredths: parsed.hundredths, ...(parsed.code && { code: parsed.code }) });
  });
  return { quantities, problems };
}
