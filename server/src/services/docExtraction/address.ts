/**
 * Document extraction: splitting a printed name-and-address block into the
 * parts the wizard stores, by a fixed grammar and nothing else.
 *
 * The reader also proposes a split. A part is filled only when this grammar
 * and the reader agree on it (verify.ts); two methods that fail in different
 * ways rarely fail the same way. When the grammar does not fit the block it
 * says so (`confident: false`) and every part is then offered, not filled.
 *
 * The grammar, read from the end of the block:
 *   name line(s) / street part(s) / city [, state] [postal code] / country
 */
import { countryCode } from './normalize.js';

export interface AddressSplit {
  name: string;
  address1?: string;
  city?: string;
  state?: string;
  zip?: string;
  /** As printed; the caller maps it to a code. */
  country?: string;
  confident: boolean;
}

const COMPANY_SUFFIX = /(?:\bco\.?,?\s*ltd|\bltd|\blimited|\binc|\bllc|\bl\.l\.c|\bcorp|\bcorporation|\bcompany|\bgmbh|\bs\.?\s?a\.?(?:\s+de\s+c\.?\s?v)?|\bs\.?r\.?l|\ba\.?s|\bsdn\.?\s*bhd|\bpvt\.?\s*ltd|\bjoint stock company|\bplc|\bb\.?v|\bpte\.?\s*ltd)\.?$/i;
const POSTAL = /^\d[\dA-Za-z-]{2,9}$/;
const STATE_AND_POSTAL = /^(.+?)\s+(\d[\dA-Za-z-]{2,9})$/;
const STATE_ALONE = /^[A-Z]{2,3}$/;

/** `lines` are the block's lines as printed, name first, with any label already removed. */
export function splitAddressBlock(lines: string[]): AddressSplit | null {
  const rows = lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (rows.length === 0) return null;

  // A long company name wraps: "Bluewater Electronics Distribution" / "Corp."
  let name = rows[0];
  let next = 1;
  while (next < rows.length && !COMPANY_SUFFIX.test(name) && !/\d/.test(rows[next]) && COMPANY_SUFFIX.test(rows[next])) {
    name = `${name} ${rows[next]}`;
    next += 1;
  }

  // One comma-separated address wrapped over a line or two reads on as one string;
  // an address printed a part per line gets its commas from the line breaks.
  const rest = rows.slice(next);
  const wrapped = rest.some((r) => r.endsWith(',')) || (rest.length <= 2 && rest.join(' ').split(',').length > 2);
  const parts = rest.join(wrapped ? ' ' : ', ').split(',').map((p) => p.trim()).filter(Boolean);
  const out: AddressSplit = { name, confident: false };
  if (parts.length < 2) return out;

  let at = parts.length - 1;
  // Country last. A US address may end "City, ST 12345" with no country printed.
  if (countryCode(parts[at])) {
    out.country = parts[at];
    at -= 1;
  } else if (!/^[A-Z]{2}\s+\d{5}(-\d{4})?$/.test(parts[at])) {
    return out;
  }
  if (at >= 0 && POSTAL.test(parts[at])) {
    out.zip = parts[at];
    at -= 1;
  }
  if (at >= 0) {
    const both = out.zip ? null : STATE_AND_POSTAL.exec(parts[at]);
    if (both && !/\d/.test(both[1])) {
      out.state = both[1];
      out.zip = both[2];
      at -= 1;
    } else if (STATE_ALONE.test(parts[at])) {
      out.state = parts[at];
      at -= 1;
    }
  }
  // The city: words, no digits. Anything else here means the grammar does not fit.
  if (at < 0 || /\d/.test(parts[at]) || parts[at].split(' ').length > 4) return out;
  out.city = parts[at];
  at -= 1;
  if (at < 0) return out;
  out.address1 = parts.slice(0, at + 1).join(', ');
  out.confident = true;
  return out;
}
