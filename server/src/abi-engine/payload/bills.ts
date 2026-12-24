/**
 * Bill numbers for the 23-record: who issued the bill (a 4-letter SCAC,
 * columns 4-7) and its number (12 characters). For vessel entries the issuer
 * is mandatory on the master bill and always required on a house bill (Entry
 * Summary Create/Update note h, ESF-156), and it "may or may not be the
 * operating conveyance carrier". So it comes from the filer: the issuer
 * typed, the code in front of the number, or, for a master bill number with
 * no code in it, the carrier typed. A number that names another company than
 * the carrier is asked about, not decided here.
 */
import type { AbiManifest } from '../../services/abi/types.js';

export interface WireBill {
  type: 'M' | 'H';
  issuerCode?: string;
  identifier: string;
}

export const isVessel = (modeOfTransport: string | undefined) => modeOfTransport === '10' || modeOfTransport === '11';
const SCAC = /^[A-Z]{4}$/;
const flat = (v: string | undefined) => (v ?? '').trim().toUpperCase();

export function wireBills(m: Pick<AbiManifest, 'bill' | 'carrier'>, modeOfTransport: string | undefined): { bills: WireBill[]; problems: string[] } {
  const problems: string[] = [];
  const vessel = isVessel(modeOfTransport);
  const carrier = flat(m.carrier?.code);

  const read = (type: 'M' | 'H', raw: string, typedIssuer: string | undefined): WireBill => {
    const number = flat(raw);
    const what = type === 'M' ? 'master bill' : 'house bill';
    const prefix = /^[A-Z]{4}(?=.)/.exec(number)?.[0];
    const typed = vessel ? flat(typedIssuer) : '';

    let issuerCode: string | undefined;
    if (typed) {
      if (!SCAC.test(typed)) problems.push(`The ${what} issuer must be a 4-letter SCAC, not "${typed}".`);
      issuerCode = typed;
    } else if (prefix && (number.length > 12 || (vessel && type === 'M' && prefix === carrier))) {
      issuerCode = prefix;
    } else if (vessel && type === 'M' && prefix && carrier) {
      problems.push(`The master bill ${number} starts with ${prefix} but the carrier is ${carrier}. Fill in the master bill issuer on the Manifest step.`);
    } else if (vessel && type === 'M' && SCAC.test(carrier)) {
      issuerCode = carrier;
    } else if (vessel) {
      problems.push(`CBP needs to know who issued the ${what} ${number}. Fill in the issuer's 4-letter SCAC on the Manifest step.`);
    }

    const identifier = issuerCode && number.startsWith(issuerCode) && number.length > 4 ? number.slice(4) : number;
    if (identifier.length > 12) problems.push(`The ${what} ${number} is too long: CBP takes 12 characters after the issuer code.`);
    return { type, ...(issuerCode && { issuerCode }), identifier };
  };

  const master = read('M', m.bill.mBOL, m.bill.issuerCode);
  // The master's number repeated with no issuer of its own is a straight bill;
  // under another issuer it is another bill (as in isf/fromFiling.ts).
  const repeated = flat(m.bill.hBOL) === flat(m.bill.mBOL) && !(vessel && flat(m.bill.houseIssuerCode));
  if (!m.bill.hBOL || repeated) return { bills: [master], problems };
  const house = read('H', m.bill.hBOL, m.bill.houseIssuerCode);
  const same = house.identifier === master.identifier && house.issuerCode === master.issuerCode;
  return { bills: same ? [master] : [master, house], problems };
}
