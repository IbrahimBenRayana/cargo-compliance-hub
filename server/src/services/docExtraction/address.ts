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
 *
 * Some blocks fit the grammar and still leave a part open, because the print
 * itself does: a name whose next line may be more of the name, or two place
 * names before the country with no postcode to say which is the city. Those
 * parts are listed in `doubt` and are never filled, even when the reader's
 * split says the same: on exactly these the two were found to be wrong
 * together (held-out run, 2026-12-01).
 *
 * One shape is settled by its own print: a US address ending "City, ST 12345"
 * with a real state code. The parts it fixes are listed in `settled`; for those
 * the reader does not have to make the same cuts, only to have read the same
 * text (verify.ts). The state, ZIP and country always are. The town, and with
 * it the street, only when the print also fixes where the town begins: after a
 * comma, or at the start of a line when the line above ends in a street word
 * or a number. "…West, Salt Lake" over "City, UT 84104" would otherwise give a
 * town called "City".
 */
import { countryCode, isSharedCountryName, isUsStateCode } from './normalize.js';

export interface AddressSplit {
  name: string;
  address1?: string;
  city?: string;
  state?: string;
  zip?: string;
  /** As printed; the caller maps it to a code. */
  country?: string;
  confident: boolean;
  /** Parts the print leaves open. Offered, never filled. */
  doubt: Array<'name' | 'address1' | 'city'>;
  /** Parts a US "…, City, ST 12345[, USA]" ending fixes by itself. Empty for any other address. */
  settled: Array<'address1' | 'city' | 'state' | 'zip' | 'country'>;
}

const COMPANY_SUFFIX = /(?:\bco\.?,?\s*ltd|\bltda|\blda|\bltd|\blimited|\binc|\bllc|\bl\.l\.c|\bllp|\bcorp|\bcorporation|\bcompany|\bco|\bgmbh|\bco\.?\s*kg|\bs\.?\s?l\.?(?:\s?u)?|\bs\.?\s?p\.?\s?a|\bk\.?\s?k|\bn\.?\s?v|\bs\.?\s?a\.?(?:\s+de\s+c\.?\s?v)?|\bs\.?r\.?l|\ba\.?s|\bsdn\.?\s*bhd|\bpvt\.?\s*ltd|\bjoint stock company|\bplc|\bb\.?v|\bpte\.?\s*ltd|\bltd\.?\s*[sş]ti|\bs\.?\s?a\.?\s?r\.?\s?l|\bs\.?\s?a\.?\s?s|\bp?jsc|\bs\.?\s?r\.?\s?o|\bd\.?\s?o\.?\s?o|\bsp\.?\s*z\s*o\.?\s?o|\bkft|\btbk)\.?$/i;
/**
 * A postcode: digits first ("518103", "4535-382"), three digits and two with a space between (Czech "466 01",
 * Swedish "543 50"), or the British ("HD6 2RW") and Canadian ("M5X 1A9") letter-first forms.
 */
const POSTCODE = String.raw`\d{3}\s\d{2}|\d[\dA-Za-z-]{2,9}|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}|[A-Z]\d[A-Z]\s?\d[A-Z]\d`;
const POSTAL = new RegExp(`^(?:${POSTCODE})$`);
const STATE_AND_POSTAL = new RegExp(`^(.+?)\\s+(${POSTCODE})$`);
const STATE_ALONE = /^[A-Z]{2,3}$/;
const US_ZIP = /^\d{5}(-\d{4})?$/;
const STATE_ZIP = /^[A-Z]{2}\s+\d{5}(-\d{4})?$/;
/** Words that mark a part as street, building or district, not as a town. Kept to terms that are not also town names. */
const STREET_WORD = /\b(?:road|rd|street|avenue|ave|boulevard|blvd|lane|drive|highway|hwy|parkway|square|plaza|zone|estate|building|bldg|block|floor|tower|centre|center|mansion|industrial|district|phase|sector|suite|unit|room)\b/i;
/** A town with the number of its district: "Colombo 02", "Dublin 2". */
const DISTRICT_TOWN = /^[^\d,]+\s\d{1,2}$/;
/** A numbered part of the premises, which has the same shape and is not a town. */
const NUMBERED_PREMISES = /^(?:lot|plot|gate|dock|bay|km|no|box|shed|level|flat|apt|apartment|warehouse|godown)\b/i;
/** Could be the name of a town or province: a few words, no number, nothing that marks it as street. */
const placeLike = (part: string) => !/\d/.test(part) && part.split(' ').length <= 4 && !STREET_WORD.test(part);

interface Part {
  text: string;
  /** A comma was printed before this part; otherwise it starts a new line. */
  afterComma: boolean;
  /**
   * Where this part begins is fixed by the print: a comma stands before it, or it starts a line and the
   * line above ends in a street word or a number, so nothing of it can have been left up there.
   * False for a part that runs over a line break.
   */
  anchored: boolean;
}

/** The last word of a line that ends in the street: "…Cimarron Road", "…Suite 804", "…25th Street". Not "…Salt Lake". */
const STREET_END = /(?:\b(?:road|rd|street|avenue|ave|boulevard|blvd|lane|drive|highway|hwy|parkway|pkwy)|\S*\d\S*)\.?$/i;

/**
 * The address lines as parts. Printed a part per line, every line break is a
 * boundary. As one comma-separated address that wraps, a line runs on into the
 * next unless it ends at a comma.
 */
function partsOf(rest: string[], wrapped: boolean): Part[] {
  const parts: Part[] = [];
  let above: string | null = null;
  for (const row of rest) {
    const open = above !== null && !above.endsWith(',') && parts.length > 0;
    row.split(',').forEach((piece, j) => {
      const text = piece.trim();
      if (!text) return;
      if (j === 0 && open && wrapped) {
        parts[parts.length - 1].text += ` ${text}`;
        parts[parts.length - 1].anchored = false;
        return;
      }
      const afterPrintedComma = j > 0 || (above !== null && above.endsWith(','));
      parts.push({ text, afterComma: j > 0 || (wrapped && parts.length > 0), anchored: afterPrintedComma || (above !== null && STREET_END.test(above)) });
    });
    above = row;
  }
  return parts;
}

function parse(name: string, doubt: AddressSplit['doubt'], all: Part[]): AddressSplit {
  const out: AddressSplit = { name, confident: false, doubt: [...doubt], settled: [] };
  const parts = all.map((p) => p.text);
  if (parts.length < 2) return out;

  let at = parts.length - 1;
  // Country last, which may itself be printed in two parts ("Taiwan, R.O.C.", "P.R." over "China").
  // A US address may end "City, ST 12345" with no country printed.
  const twoPart = at >= 2 && countryCode(`${parts[at - 1]} ${parts[at]}`) ? `${parts[at - 1]}${all[at].afterComma ? ',' : ''} ${parts[at]}` : null;
  if (twoPart) {
    out.country = twoPart;
    at -= 2;
  } else if (isUsStateCode(parts[at])) {
    // "CA" is a country code and a state code. After a town, with nothing else to go on, it is neither for certain.
    return out;
  } else if (countryCode(parts[at]) || isSharedCountryName(parts[at])) {
    out.country = parts[at];
    at -= 1;
  } else if (!STATE_ZIP.test(parts[at])) {
    return out;
  }
  let zipApart = false;
  if (at >= 0 && POSTAL.test(parts[at])) {
    out.zip = parts[at];
    zipApart = true;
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
  // The city: words, no digits. Anything else here means the grammar does not fit. With the postcode standing
  // apart, a one- or two-digit number after the words is the town's district, not a postcode.
  const district = at >= 0 && zipApart && !out.state && DISTRICT_TOWN.test(parts[at]) && !STREET_WORD.test(parts[at]) && !NUMBERED_PREMISES.test(parts[at]);
  if (at < 0 || (/\d/.test(parts[at]) && !district) || parts[at].split(' ').length > 4) return out;
  out.city = parts[at];
  const cityAnchored = all[at].anchored;
  at -= 1;
  if (at < 0) return out;
  // "…, Tan Uyen, Binh Duong, Vietnam": with no postcode and no state code, the last place name may be
  // the province and the one before it the town. Position alone does not say.
  if (!out.zip && !out.state && placeLike(parts[at])) {
    for (const part of ['city', 'address1'] as const) if (!out.doubt.includes(part)) out.doubt.push(part);
  }
  // A street does not hold a state and ZIP of its own: that is two addresses run together.
  if (parts.slice(0, at + 1).some((part) => STATE_ZIP.test(part))) return out;
  out.address1 = parts.slice(0, at + 1).join(', ');
  out.confident = true;
  if (out.state && isUsStateCode(out.state) && out.zip && US_ZIP.test(out.zip) && (!out.country || countryCode(out.country) === 'US')) {
    out.settled = ['state', 'zip', 'country'];
    if (cityAnchored && !STREET_WORD.test(out.city)) out.settled.push('city', 'address1');
  }
  return out;
}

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

  // A name with no legal form at its end, followed by a line with no number in it: that line may be
  // the rest of the name ("…Home Furnishings" / "Distribution Center") or the start of the address.
  const nameOpen = !COMPANY_SUFFIX.test(name) && next < rows.length && !/\d/.test(rows[next]);
  const doubt: AddressSplit['doubt'] = nameOpen ? ['name', 'address1'] : [];

  // One comma-separated address wrapped over a line or two reads on as one string;
  // an address printed a part per line gets its boundaries from the line breaks.
  const rest = rows.slice(next);
  const wrapped = rest.some((r) => r.endsWith(',')) || (rest.length <= 2 && rest.join(' ').split(',').length > 2);
  const first = parse(name, doubt, partsOf(rest, wrapped));
  if (first.confident || !wrapped) return first;
  // A part per line, with one long line that wraps at a comma: read that way when the other way does not fit.
  const perLine = parse(name, doubt, partsOf(rest, false));
  return perLine.confident ? perLine : first;
}
