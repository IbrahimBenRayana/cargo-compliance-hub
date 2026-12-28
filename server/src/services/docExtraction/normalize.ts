/**
 * Document extraction, step 4 (map): turning a printed value into the form
 * the wizard stores, or declining to.
 *
 * Every function here is a table or a strict pattern. None of them guesses:
 * a country name that could mean two countries, a date that reads two ways,
 * a port name that matches two ports all come back unresolved, and the field
 * is then offered for the user to settle instead of being filled.
 */
import ports from './ports.generated.json' with { type: 'json' };
import { isValidContainerNumber, normalizeContainerNumber } from './iso6346.js';
import { ISO_COUNTRY_CODES } from './isoCountries.js';
import { QUANTITY_UNITS } from './unitTable.js';

export { ISO_COUNTRY_CODES };

/** Case, spacing and punctuation folded away: for comparing what two pages print. */
export function fold(text: string): string {
  return text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// ─── Countries ────────────────────────────────────────────

const COUNTRY_BY_NAME = new Map<string, string>();
/** Names that are a country's, but more than one country's ("Korea"): recognised as a country, never given a code. */
const SHARED_COUNTRY_NAMES = new Set<string>(['korea', 'congo']);
{
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  /** Names that more than one code answers to: nobody's. */
  const shared = new Set<string>();
  const put = (name: string, code: string) => {
    const key = fold(name);
    if (!key || shared.has(key)) return;
    const held = COUNTRY_BY_NAME.get(key);
    if (held && held !== code) {
      COUNTRY_BY_NAME.delete(key);
      shared.add(key);
      SHARED_COUNTRY_NAMES.add(key);
      return;
    }
    COUNTRY_BY_NAME.set(key, code);
  };
  for (const code of ISO_COUNTRY_CODES) {
    const name = names.of(code);
    if (!name || name === code) continue;
    put(name, code);
    // "Myanmar (Burma)", "Congo - Kinshasa": the part before the bracket is a name people print; a dash form is not.
    const plain = name.replace(/\s*\(.*\)\s*$/, '');
    if (plain !== name) put(plain, code);
  }
  const aliases: Record<string, string[]> = {
    US: ['usa', 'u s a', 'u s', 'united states of america', 'america'],
    CN: ['p r china', 'pr china', 'prc', 'peoples republic of china', 'people s republic of china', 'china mainland', 'mainland china'],
    VN: ['viet nam', 'socialist republic of vietnam'],
    KR: ['republic of korea', 'korea republic of', 'south korea', 'korea south', 'rok'],
    TW: ['taiwan r o c', 'taiwan roc', 'chinese taipei', 'taiwan china', 'taiwan province of china'],
    HK: ['hong kong', 'hong kong sar', 'hong kong china', 'hongkong'],
    MO: ['macau', 'macao', 'macau sar', 'macao sar'],
    GB: ['uk', 'u k', 'great britain', 'england', 'united kingdom of great britain and northern ireland'],
    AE: ['uae', 'u a e'],
    TR: ['turkey', 'turkiye', 'republic of turkey', 'republic of turkiye'],
    RU: ['russian federation'],
    CZ: ['czech republic', 'cesko', 'ceska republika'],
    TH: ['kingdom of thailand'],
    IN: ['republic of india'],
    MX: ['united mexican states', 'estados unidos mexicanos'],
    NL: ['holland', 'the netherlands', 'nederland'],
    MM: ['burma', 'myanmar'],
    CI: ['ivory coast'],
    PH: ['the philippines', 'republic of the philippines'],
    ID: ['republic of indonesia'],
    // Countries as they print their own name.
    BR: ['brasil'], DE: ['federal republic of germany', 'deutschland'], ES: ['espana'], IT: ['italia'], PL: ['polska'], BE: ['belgique', 'belgie'],
    CH: ['schweiz', 'suisse', 'svizzera'], AT: ['osterreich'], SE: ['sverige'], DK: ['danmark'], NO: ['norge'], FI: ['suomi'],
    HU: ['magyarorszag'],
  };
  for (const [code, list] of Object.entries(aliases)) for (const alias of list) COUNTRY_BY_NAME.set(alias, code);
  // "Korea" alone could be either country; "Congo" alone, either Congo.
  COUNTRY_BY_NAME.delete('korea');
  COUNTRY_BY_NAME.delete('congo');
}

/** ISO 3166-1 alpha-2 for a printed country, or null when the name is unknown or could mean two countries. */
export function countryCode(printed: string): string | null {
  const key = fold(printed);
  if (!key) return null;
  const byName = COUNTRY_BY_NAME.get(key);
  if (byName) return byName;
  // A printed two-letter code is taken as a code only when it is one.
  if (/^[A-Za-z]{2}$/.test(printed.trim())) {
    const code = printed.trim().toUpperCase();
    return ISO_COUNTRY_CODES.includes(code) ? code : null;
  }
  return null;
}

/** True for a printed name that is a country's but not one country's: the address grammar still knows it is the country line. */
export function isSharedCountryName(printed: string): boolean {
  return SHARED_COUNTRY_NAMES.has(fold(printed));
}

// ─── Dates ────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y: number, m: number, d: number): string | null => {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
};

/**
 * A printed date as ISO dates it can mean. One reading: certain. Two: a
 * numeric date such as 04/12/2026, which is the 4th of December or the 12th
 * of April. None: not a date we recognise.
 */
export function parseDate(printed: string): string[] {
  const s = printed.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return [iso(+m[1], +m[2], +m[3])].filter((v): v is string => !!v);
  m = /^(\d{1,2})[\s.-]+([A-Za-z]{3,9})\.?[\s.,-]+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    return [iso(+m[3], month, +m[1])].filter((v): v is string => !!v);
  }
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    return [iso(+m[3], month, +m[2])].filter((v): v is string => !!v);
  }
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(s);
  if (m) {
    const dayFirst = iso(+m[3], +m[2], +m[1]);
    const monthFirst = iso(+m[3], +m[1], +m[2]);
    return [...new Set([dayFirst, monthFirst].filter((v): v is string => !!v))];
  }
  return [];
}

// ─── Cargo line values ────────────────────────────────────

/** The six harmonised digits of a printed HS code, or null. Digits seven on are the exporter's own. */
export function hts6(printed: string): string | null {
  const s = printed.trim();
  if (!/^\d[\d.\s-]*\d$/.test(s)) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 10) return null;
  const chapter = Number(digits.slice(0, 2));
  // Chapters 98 and 99 are US special provisions, never a foreign invoice's HS code.
  return chapter >= 1 && chapter <= 97 ? digits.slice(0, 6) : null;
}

/** The wizard's quantity unit for a printed one, or null when there is no equivalent ("SETS"). */
export function quantityUnit(printed: string): string | null {
  const key = fold(printed);
  // Own keys only: a table is an object, and "constructor" is not a unit.
  return Object.hasOwn(QUANTITY_UNITS, key) ? QUANTITY_UNITS[key] : null;
}

/** K or L when a weight column's header names kilograms or pounds; null when it names neither. */
export function weightUnitFromHeader(header: string): 'K' | 'L' | null {
  const h = fold(header);
  if (/\b(kg|kgs|kilogram|kilograms)\b/.test(h)) return 'K';
  if (/\b(lb|lbs|pound|pounds)\b/.test(h)) return 'L';
  return null;
}

/** A printed positive number ("1,534", "640.5") as the plain number the form takes. */
export function positiveNumber(printed: string): string | null {
  const s = printed.trim().replace(/,(?=\d{3}\b)/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? String(n) : null;
}

/** The 45-character limit on an ISF description: cut at the last word boundary that fits. */
export function shortenDescription(description: string, max = 45): string {
  if (description.length <= max) return description;
  const cut = description.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : description.slice(0, max)).replace(/[\s,;:]+$/, '');
}

/** A container number with a correct check digit, in the stored shape; null otherwise. */
export function containerNumber(printed: string): string | null {
  const n = normalizeContainerNumber(printed);
  return n && isValidContainerNumber(n) ? n : null;
}

// ─── Vessel and voyage printed in one field ───────────────

/**
 * Splits "PIONEER / 142E" or "PIONEER V.142E". `certain` is false when the
 * only thing between the two is a space: the last word of a vessel's name
 * and a voyage number then look alike.
 */
export function splitVesselVoyage(printed: string): { vessel: string; voyage: string; certain: boolean } | null {
  const s = printed.trim().replace(/\s+/g, ' ');
  let m = /^(.+?)\s*\/\s*(\S+)$/.exec(s) ?? /^(.+?)\s+(?:V\.|VOY\.?|VOYAGE)\s*(\S+)$/i.exec(s);
  if (m) return { vessel: m[1].trim(), voyage: m[2].trim(), certain: true };
  m = /^(.+)\s+(\S*\d\S*)$/.exec(s);
  return m ? { vessel: m[1].trim(), voyage: m[2].trim(), certain: false } : null;
}

// ─── SCAC ─────────────────────────────────────────────────

/** Ocean carriers' SCACs: a master bill number starting with one of these names its carrier. */
export const OCEAN_CARRIER_SCACS = new Set([
  'MAEU', 'MSCU', 'CMDU', 'COSU', 'HLCU', 'ONEY', 'EGLV', 'YMLU', 'OOLU', 'ZIMU', 'HDMU', 'WHLC', 'PCIU', 'ACLU',
  'SMLU', 'MATS', 'APLU', 'ANNU', 'SUDU', 'HMMU', 'KKLU', 'NYKS', 'MOLU', 'SEAU', 'SAFM', 'TSHG', 'SNKO', 'KMTU',
  'CHNJ', 'WWSU', 'TOTE', 'CROW', 'BANQ', 'SITC', 'IILU', 'TJFH', 'HSGL', 'CULU', 'ESPU', 'MEDU', 'GSLU', 'ARKU',
]);

export function scac(printed: string): string | null {
  const s = printed.trim().toUpperCase();
  return /^[A-Z]{4}$/.test(s) ? s : null;
}

/** The carrier SCAC a master bill number begins with, when that prefix is a known ocean carrier. */
export function scacFromBillNumber(billNumber: string): string | null {
  const prefix = billNumber.trim().toUpperCase().slice(0, 4);
  return OCEAN_CARRIER_SCACS.has(prefix) ? prefix : null;
}

/** A bill number in the shape the validator accepts, or null. */
export function billNumber(printed: string): string | null {
  const s = printed.trim().replace(/\s+/g, '');
  return /^[A-Za-z0-9\-/.]{4,50}$/.test(s) ? s.toUpperCase() : null;
}

// ─── Ports ────────────────────────────────────────────────

type PortRow = [code: string, names: string, keywords?: string[]];

/** Every state and territory a US port sits in: postal abbreviation to name, both folded. */
const US_STATES: Record<string, string> = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut', de: 'delaware',
  fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky',
  la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri',
  mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york',
  nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island',
  sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington',
  wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming', dc: 'dc', pr: 'puerto rico', vi: 'virgin islands', gu: 'guam',
};
/** True for the two-letter postal code of a US state or territory. */
export function isUsStateCode(printed: string): boolean {
  return /^[A-Za-z]{2}$/.test(printed.trim()) && Object.hasOwn(US_STATES, printed.trim().toLowerCase());
}

const STATE_NAMES = [...new Set(Object.values(US_STATES))].sort((a, b) => b.length - a.length);

/** The state a Schedule D entry ends with. The table prints a few with extra words ("Texas Marcelino Serna POE"). */
function stateIn(printed: string): string {
  const text = fold(printed);
  if (Object.hasOwn(US_STATES, text)) return US_STATES[text];
  return STATE_NAMES.find((name) => ` ${text} `.includes(` ${name} `)) ?? text;
}

interface IndexedPort {
  code: string;
  /** Folded: the state (Schedule D) or the country (Schedule K) the entry ends with. */
  place: string;
  placeCode: string | null;
  placeWords: Set<string>;
  /** Folded parts printed between this name and the place: a facility's city, a province ("NFLD", "Tasmania"). */
  regions: Set<string>;
}

/**
 * Each schedule indexed once by the names a port answers to. A table entry
 * reads "Name[, region]; Other name[, region], Place", and long entries end
 * their last listed name with "(+3 more)", the rest being in the keywords.
 */
function indexPorts(rows: PortRow[], schedule: 'D' | 'K'): { byName: Map<string, IndexedPort[]>; places: Set<string> } {
  const byName = new Map<string, IndexedPort[]>();
  const places = new Set<string>();
  for (const [code, label, keywords] of rows) {
    const at = label.lastIndexOf(',');
    const place = schedule === 'D' ? stateIn(label.slice(at + 1)) : fold(label.slice(at + 1));
    places.add(place);
    const shared = { code, place, placeCode: schedule === 'K' ? countryCode(label.slice(at + 1)) : null, placeWords: new Set(place.split(' ')) };
    const entries = [...label.slice(0, at).split(';'), ...(keywords ?? []).flatMap((k) => k.split(';'))];
    for (const entry of entries) {
      const [name, ...regions] = entry.replace(/\s*\(\+\d+ more\)\s*$/, '').split(',').map((part) => fold(part));
      if (!name) continue;
      const held = byName.get(name) ?? [];
      const same = held.find((port) => port.code === code);
      if (same) regions.forEach((r) => same.regions.add(r));
      else byName.set(name, [...held, { ...shared, regions: new Set(regions.filter(Boolean)) }]);
    }
  }
  return { byName, places };
}
const PORT_INDEX = { D: indexPorts(ports.scheduleD as PortRow[], 'D'), K: indexPorts(ports.scheduleK as PortRow[], 'K') };

/**
 * Whether a printed qualifier ("SC", "NFLD", "P.R. China") is where this port
 * is. Compared whole, never as a piece of text: "NE" once matched Portland,
 * Maine because "maine" contains it, and "Uruguay" an Argentine entry that
 * lists Concepcion del Uruguay.
 */
function isWhere(qualifier: string, port: IndexedPort, schedule: 'D' | 'K'): boolean {
  if (port.regions.has(qualifier)) return true;
  if (schedule === 'D') return (Object.hasOwn(US_STATES, qualifier) ? US_STATES[qualifier] : qualifier) === port.place || countryCode(qualifier) === 'US';
  if (qualifier === port.place) return true;
  const code = countryCode(qualifier);
  if (code) return code === port.placeCode;
  // Not a country we know by that name. If the table has a place of exactly that name it is a different
  // place; otherwise a shortened form of this one ("Korea" for "Korea, South") is taken, the port name deciding.
  if (PORT_INDEX.K.places.has(qualifier)) return false;
  return qualifier.split(' ').every((word) => port.placeWords.has(word));
}

/**
 * The one port code a printed port name resolves to, or null when it matches
 * none or more than one. The first part of the printed name must be a port's
 * own name; every further part (a state, a province, a country) must be where
 * that port is. "Charleston, SC" is 1601; "Charleston" alone is not resolved,
 * because there are two.
 */
export function resolvePort(printed: string, schedule: 'D' | 'K'): string | null {
  const parts = printed.split(',').map((p) => fold(p)).filter(Boolean);
  if (parts.length === 0) return null;
  const [city, ...qualifiers] = parts;
  const matches = (PORT_INDEX[schedule].byName.get(city) ?? []).filter((port) => qualifiers.every((q) => isWhere(q, port, schedule)));
  return matches.length === 1 ? matches[0].code : null;
}
