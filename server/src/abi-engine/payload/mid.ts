/**
 * Manufacturer ID (MID) derivation — CBP Directive 3500-13 (Nov 24, 1986),
 * as republished in the appendix to 19 CFR part 102 ("Rules for
 * Constructing the Manufacturer Identification Code") and referenced by
 * the Add Manufacturer Name & Address chapter (AMF-5/AMF-23).
 *
 * Construction: [country 2] [name 3+3] [street number ≤4] [city 3], max 15.
 *   1. Country — ISO code, EXCEPT: Canadian manufacturers use the
 *      province/territory X-codes instead of 'CA' (AMF-13 Note 1); US
 *      manufacturers always use 'US' (never the 24 state-like ISO codes,
 *      AMF-13 Note 2).
 *   2. Name — first three characters of each of the first two "words".
 *      Articles/conjunctions (A, AN, AND, OF, THE), lone initials and the
 *      prefixes PT, JSC, OAO, OOO and ZAO are ignored; a run of single-letter
 *      initials counts as one word ("A B C Co" → 'ABC'); hyphenated words
 *      are one word ("Fritz-Werner" → 'FRI'); punctuation is dropped.
 *   3. Street number — first four digits of the largest number on the
 *      street line, a suite or P.O. box included; commas, hyphens and
 *      periods inside a number are dropped ("25-27" → 2527).
 *   4. City — first three ALPHA characters of the city (English spelling;
 *      no Flughafen/Postfach/Cedex/County prefixes — AMF-16 Note 1).
 *
 * Two points of the appendix are not in what entries send, only in
 * `byRegulation`: a one-word name gives three characters there, and a
 * city-state its country's name. ACE's certification environment holds
 * TWNICSAN435TAI for the firm NICSAN and HKG cities as typed, so CBP's
 * answer to an $I is needed before that changes.
 *
 * ACE is the final authority: the $I Add-Manufacturer application derives
 * the MID server-side and returns it (AMF-18 Note 2) — a locally derived
 * MID that disagrees is corrected there. Derive here, verify via $I once
 * connected.
 */
import { RecordCodecError, type CodecIssue } from '../records/codec.js';
import { wireText } from './wireText.js';

function fail(field: string, message: string): never {
  const issue: CodecIssue = { record: 'MidDerivation', field, message };
  throw new RecordCodecError([issue]);
}

/** Canadian province/territory → MID prefix (AMF-13 Note 1). */
export const CANADIAN_PROVINCE_MID_CODES: Record<string, string> = {
  AB: 'XA', ALBERTA: 'XA',
  NB: 'XB', 'NEW BRUNSWICK': 'XB',
  BC: 'XC', 'BRITISH COLUMBIA': 'XC',
  MB: 'XM', MANITOBA: 'XM',
  NS: 'XN', 'NOVA SCOTIA': 'XN',
  ON: 'XO', ONTARIO: 'XO',
  PE: 'XP', PEI: 'XP', 'PRINCE EDWARD ISLAND': 'XP',
  QC: 'XQ', QUEBEC: 'XQ',
  SK: 'XS', SASKATCHEWAN: 'XS',
  NT: 'XT', 'NORTHWEST TERRITORIES': 'XT',
  NU: 'XV', NUNAVUT: 'XV',
  NL: 'XW', NF: 'XW', NEWFOUNDLAND: 'XW', 'NEWFOUNDLAND AND LABRADOR': 'XW',
  YT: 'XY', YUKON: 'XY', 'YUKON TERRITORY': 'XY',
};

/** Left out before anything else, so "J and K" is "J K". The word "a" is a lone initial. */
const IGNORED_WORDS = new Set(['AN', 'AND', 'OF', 'THE']);
/** Company forms that stand in front of the name (paragraph 3b). */
const IGNORED_PREFIXES = new Set(['PT', 'JSC', 'OAO', 'OOO', 'ZAO']);
/** General words the appendix itself skips (paragraph 3a and its examples), unless only a company form follows. Others are for a person to see. */
const GENERAL_WORDS = /^\W*(FABRICA +DE +ARTIGOS +DE +VESTUARIO|COMPANHIA +TEXTIL)\W+(?=\w)(?!(LTDA|LDA|LTD|LIMITADA|S\W*A|SARL|INC|CO)\W*$)/;
const CITY_STATES: Record<string, string> = { HK: 'HON', SG: 'SIN', MO: 'MAC' };

/** Split a firm name into MID "words": initials runs merge, hyphens join. */
function nameWords(name: string): string[] {
  const tokens = wireText(name)
    .replace(GENERAL_WORDS, '')
    .replace(/[-'`]/g, '') // one word: Fritz-Werner, Marco's
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(' ')
    .filter((t) => t && !IGNORED_WORDS.has(t));
  const words: Array<{ text: string; initials: number }> = [];
  for (const token of tokens) {
    const last = words[words.length - 1];
    if (token.length === 1 && last?.initials) { last.text += token; last.initials += 1; }
    else words.push({ text: token, initials: token.length === 1 ? 1 : 0 });
  }
  const naming = words.filter((w) => !(w.initials === 1 && /[A-Z]/.test(w.text)));
  while (naming.length > 1 && IGNORED_PREFIXES.has(naming[0].text)) naming.shift();
  // A firm called just "X" still has a name.
  return (naming.length > 0 ? naming : words).map((w) => w.text);
}

/** "Québec", "Newfoundland & Labrador" and "QC, Canada" as the list above has them. */
const provinceKey = (raw: string | undefined) => wireText(raw).replace(/\./g, '').replace(/&/g, ' AND ').replace(/[^A-Z ]/g, ' ').replace(/ +/g, ' ').trim().replace(/ CANADA$/, '');

export interface MidParty {
  name: string;
  /** Street address line ("435 Industrial Rd"). Optional. */
  address?: string;
  city?: string;
  /** ISO country code of the manufacturer's location. */
  countryCode: string;
  /** Canadian province/territory (code or name) — required semantics for CA. */
  stateOrProvince?: string;
}

/** Derive the MID per Directive 3500-13. Throws when the inputs cannot yield one. */
export function deriveMid(party: MidParty, { byRegulation = false } = {}): string {
  const country = party.countryCode?.trim().toUpperCase();
  if (!country || country.length !== 2) {
    fail('countryCode', `a 2-char ISO country code is required, got '${party.countryCode ?? ''}'`);
  }
  let prefix = country;
  if (country === 'CA') {
    const province = CANADIAN_PROVINCE_MID_CODES[provinceKey(party.stateOrProvince)];
    if (!province) {
      fail('stateOrProvince', `Canadian manufacturers use province codes in the MID (AMF-13 Note 1); unknown province '${party.stateOrProvince ?? ''}'`);
    }
    prefix = province;
  }

  const words = nameWords(party.name ?? '');
  if (words.length === 0) {
    fail('name', 'a firm name is required to derive the MID');
  }
  // One word: see the note on `byRegulation` above.
  const namePart = words.length === 1 ? words[0].slice(0, byRegulation ? 3 : 6) : words.slice(0, 2).map((w) => w.slice(0, 3)).join('');

  // The first four digits of the LARGEST number on the street line
  // (CBP MID rules: '232 Main Street, Suite 1234' -> 1234; '3F, No. 1288' -> 1288).
  let numberPart = '';
  if (party.address) {
    const numbers = (wireText(party.address).match(/\d+(?:[-,.]\d+)*/g) ?? []).map((n) => n.replace(/\D/g, ''));
    let largest: string | undefined;
    for (const n of numbers) {
      if (largest === undefined || Number(n) > Number(largest)) largest = n;
    }
    if (largest) numberPart = largest.slice(0, 4);
  }

  let cityPart = '';
  if (party.city) {
    cityPart = wireText(party.city).trim().replace(/^THE /, '').replace(/[^A-Z]/g, '').slice(0, 3);
  }

  if (byRegulation && CITY_STATES[country]) cityPart = CITY_STATES[country];

  const mid = `${prefix}${namePart}${numberPart}${cityPart}`;
  if (mid.length > 15) {
    // By construction 2+6+4+3 = 15; defensive guard.
    return mid.slice(0, 15);
  }
  return mid;
}
