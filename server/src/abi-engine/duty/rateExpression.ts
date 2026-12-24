/**
 * HTS rate-expression parser (duty engine, workstream F).
 *
 * The HTS "General" rate-of-duty column is free text. The engine supports
 * the forms the certification scenarios exercise:
 *   "Free"                       → no duty
 *   "2.6%"                       → ad valorem
 *   "$1.50/kg", "4.4¢/kg"        → specific (per unit of quantity 1)
 *   "4.4¢/kg + 4%"               → compound (sum of components)
 *   "The duty provided in the applicable subheading + 25%" (or "plus")
 *                                → ch.99 overlay surcharge (Section 301/232
 *                                  lines): ad valorem on the value of the
 *                                  ch.1–97 tariff(s) on the same line
 *   "The duty provided in the applicable subheading", "No change"
 *                                → nothing on the ch.99 line itself
 * Anything else throws — filer-computed duty must never be guessed.
 *
 * The "Special" column groups preference rates by SPI program, e.g.
 *   "Free (A*, AU, BH, CL, D, E, IL, JO, KR, MA, OM, P, PA, PE, S, SG)"
 *   "Free (AU, BH) 2.5% (JO)"
 * pickSpecialRate() extracts the rate expression a claimed SPI qualifies
 * for, or null when the program is not listed for the subheading.
 *
 * Fixed-point units, chosen to be exact for every published HTS rate:
 *   ad valorem   → basis points ×100 (2.6%  → 26000 per-million)
 *   specific     → micro-dollars per unit ($0.044 → 44000)
 */
import { RecordCodecError, type CodecIssue } from '../records/codec.js';

export type RateComponent =
  | { kind: 'free' }
  | { kind: 'adValorem'; perMillion: number }
  | { kind: 'specific'; microDollarsPerUnit: number; unit: string }
  /** Ch.99 "duty of the applicable subheading + X%": the X% part, computed
   *  on the value of the OTHER (ch.1–97) tariffs of the same line. */
  | { kind: 'overlaySurcharge'; perMillion: number };

function fail(expression: string, message: string): never {
  const issue: CodecIssue = { record: 'RateExpression', field: expression, message };
  throw new RecordCodecError([issue]);
}

function parseComponent(raw: string, full: string): RateComponent {
  const text = raw.trim();

  const percent = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (percent) {
    return { kind: 'adValorem', perMillion: Math.round(Number(percent[1]) * 10000) };
  }

  const dollars = text.match(/^\$(\d+(?:\.\d+)?)\s*\/\s*([a-zA-Z0-9.]+)$/);
  if (dollars) {
    return { kind: 'specific', microDollarsPerUnit: Math.round(Number(dollars[1]) * 1_000_000), unit: dollars[2].toLowerCase() };
  }

  const cents = text.match(/^(\d+(?:\.\d+)?)\s*[¢c]\s*\/\s*([a-zA-Z0-9.]+)$/);
  if (cents) {
    return { kind: 'specific', microDollarsPerUnit: Math.round(Number(cents[1]) * 10_000), unit: cents[2].toLowerCase() };
  }

  fail(full, `unsupported rate component '${text}'`);
}

/** Parse an HTS rate expression into components. Throws on unsupported forms. */
export function parseRateExpression(expression: string): RateComponent[] {
  const text = expression.trim();
  if (text === '' ) fail(expression, 'empty rate expression');
  if (/^free$/i.test(text)) return [{ kind: 'free' }];

  // Ch.99 overlay wording (Section 301/232 additional-duty subheadings).
  // USITC writes both '+ 25%' and 'plus 25%' (9903.88.01).
  const overlay = text.match(
    /^the duty provided in the applicable subheading\s*(?:\+|plus)\s*(\d+(?:\.\d+)?)\s*%$/i
  );
  if (overlay) {
    return [{ kind: 'overlaySurcharge', perMillion: Math.round(Number(overlay[1]) * 10000) }];
  }
  // Exemption and no-change headings (9903.05.90, 9903.05.94, 9903.82.03):
  // nothing on the ch.99 line, the base keeps its own duty (audit MHT-02).
  if (/^the duty provided in the applicable subheading$/i.test(text) || /^no change$/i.test(text)) {
    return [{ kind: 'free' }];
  }

  return text.split('+').map((part) => parseComponent(part, expression));
}

/**
 * Pick the preference rate a claimed SPI program qualifies for from an HTS
 * "Special" column expression. Returns the rate expression text (parseable by
 * parseRateExpression) or null when the program is not listed.
 *
 * Program matching: a listing token matches the claim when they are equal, or
 * when the token is the claim plus a trailing '*' (e.g. listing 'A*' covers a
 * claim of 'A' — the asterisk marks partial-article coverage, which is the
 * filer's responsibility to have verified). 'A+' is a DIFFERENT program
 * (GSP least-developed) and only matches an 'A+' claim.
 */
export function pickSpecialRate(specialExpression: string, spiCode: string): string | null {
  const claim = spiCode.trim().toUpperCase();
  if (claim === '') return null;
  const groups = specialExpression.matchAll(/([^()]+)\(([^)]+)\)/g);
  for (const group of groups) {
    const rateText = group[1].trim().replace(/,$/, '');
    const programs = group[2].split(',').map((p) => p.trim().toUpperCase());
    for (const token of programs) {
      if (token === claim || token === `${claim}*`) {
        return rateText === '' ? null : rateText;
      }
    }
  }
  return null;
}

/**
 * How a ch.99 heading's General text relates to the base classification it
 * is reported with (audit ENG-03, MHT-01/02), checked against every duty
 * CERT accepted:
 *   additional  'the duty provided in the applicable subheading + X%':
 *               X% of the base value; the base keeps its column-1 duty
 *               (301 lists, CN NT52, 232 content buckets: 013, 028, 059)
 *   none        'the duty provided in the applicable subheading', 'No
 *               change': 0 here, base unchanged (.05.90, .82.03)
 *   replacement a plain rate ('12.5%', '15%', '40%', a 9902 'Free'): the
 *               rate is the line's whole duty, so the base deposits 0;
 *               any other 'Free' (9999 markers, exemptions) is 'none'
 *               (ACE's '[base] replaced': 019, 023, 024, NT52 EU/JP/CH)
 *   unknown     blank (quota and country-list sub-rows): never guessed
 */
export type Ch99Semantics = 'additional' | 'none' | 'replacement' | 'unknown';

export function ch99Semantics(htsNumber: string, expression: string): Ch99Semantics {
  const text = expression.trim();
  if (/^the duty provided in the applicable subheading\s*(?:\+|plus)/i.test(text)) return 'additional';
  if (/^the duty provided in the applicable subheading$/i.test(text) || /^no change$/i.test(text)) return 'none';
  if (text === '') return 'unknown';
  // A 9902 suspension's 'Free' replaces column 1; any other 'Free' (9999
  // statistical markers, exemption rows) adds nothing.
  if (/^free$/i.test(text)) return htsNumber.startsWith('9902') ? 'replacement' : 'none';
  return 'replacement';
}

export interface DutyBasis {
  /** Entered value in whole dollars (50-record Value of Goods). */
  valueDollars: number;
  /** Quantity 1 in hundredths (two implied decimals), when reported. */
  quantity1Hundredths?: number;
  uomCode1?: string;
  quantity2Hundredths?: number;
  uomCode2?: string;
  /**
   * Combined value of the line's ch.1–97 tariffs, for ch.99 overlay
   * surcharges ("duty of the applicable subheading + X%"). Supplied by the
   * engine when the line carries multiple tariffs.
   */
  applicableSubheadingValueDollars?: number;
}

/** Rate units as USITC writes them after the slash, as CBP reporting units. */
const RATE_UNITS: Record<string, string> = {
  kg: 'KG', g: 'G', t: 'T', liter: 'L', 'pf.liter': 'PFL',
  bbl: 'BBL', 'pr.': 'PRS', gross: 'GR', jewel: 'JWL', 'doz.': 'DOZ',
  m2: 'M2', m3: 'M3', '1000': 'K', thousand: 'K',
  each: 'NO', article: 'NO', head: 'NO',
};
/** Exact multiples only: the size of one unit in its family's base unit. */
const UNIT_FAMILY: Record<string, { family: string; size: number }> = {
  G: { family: 'mass', size: 1 }, KG: { family: 'mass', size: 1000 }, T: { family: 'mass', size: 1_000_000 },
  NO: { family: 'count', size: 1 }, K: { family: 'count', size: 1000 },
};

/**
 * The quantity a specific rate multiplies: the reported quantity in the
 * rate's own unit, whichever position it is in. Units nobody stated, or a
 * rate unit we do not know on a one-unit tariff, use quantity 1 as reported.
 */
function quantityForRate(rateUnit: string, basis: DutyBasis, expression: string): number {
  const reported = [
    { hundredths: basis.quantity1Hundredths, code: basis.uomCode1 },
    { hundredths: basis.quantity2Hundredths, code: basis.uomCode2 },
  ].filter((q): q is { hundredths: number; code: string | undefined } => q.hundredths !== undefined);
  if (reported.length === 0) fail(expression || rateUnit, 'specific rate requires quantity 1');

  const wanted = RATE_UNITS[rateUnit];
  if (reported.length === 1 && (!wanted || !reported[0].code)) return reported[0].hundredths / 100;
  const exact = wanted && reported.find((q) => q.code === wanted);
  if (exact) return exact.hundredths / 100;
  const target = wanted ? UNIT_FAMILY[wanted] : undefined;
  for (const q of reported) {
    const from = q.code ? UNIT_FAMILY[q.code] : undefined;
    if (target && from?.family === target.family) return ((q.hundredths / 100) * from.size) / target.size;
  }
  fail(expression || rateUnit, `the duty rate is per ${rateUnit} ('${expression}') and no quantity is reported in that unit`);
}

/**
 * Compute the estimated duty in cents for one tariff line.
 * Specific components need a quantity in the unit the rate prescribes.
 */
export function computeDutyCents(components: RateComponent[], basis: DutyBasis, expression = ''): number {
  let totalMicroDollars = 0;
  for (const component of components) {
    if (component.kind === 'free') continue;
    if (component.kind === 'adValorem') {
      totalMicroDollars += basis.valueDollars * component.perMillion;
    } else if (component.kind === 'overlaySurcharge') {
      if (basis.applicableSubheadingValueDollars === undefined) {
        fail(expression, 'ch.99 overlay surcharge requires the applicable-subheading value');
      }
      totalMicroDollars += basis.applicableSubheadingValueDollars * component.perMillion;
    } else {
      totalMicroDollars += quantityForRate(component.unit, basis, expression) * component.microDollarsPerUnit;
    }
  }
  // Micro-dollars → cents, standard rounding (ESF-186).
  return Math.round(totalMicroDollars / 10_000);
}
