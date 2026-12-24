/**
 * How CBP will read the bill numbers on a vessel entry: a 4-letter issuer and
 * up to 12 characters. Mirrors the server (abi-engine/payload/bills.ts), which
 * decides; this shows it while typing.
 */
import type { ABIDocumentDraft } from '@/api/client';

export interface BillReading {
  issuer?: string;
  number: string;
  /** Why the issuer is not settled. */
  error?: string;
}

const flat = (v: string | undefined) => (v ?? '').trim().toUpperCase();

export const isVesselEntry = (d: ABIDocumentDraft) => d.modeOfTransport === '10' || d.modeOfTransport === '11';

/** CBP takes 20 characters (20-record conveyance name), and needs it for every vessel entry. */
export function vesselNameError(d: ABIDocumentDraft): 'missing' | 'long' | undefined {
  if (!isVesselEntry(d)) return undefined;
  const name = d.manifest?.[0]?.carrier?.vesselName?.trim() ?? '';
  return !name ? 'missing' : name.length > 20 ? 'long' : undefined;
}

export function readBills(d: ABIDocumentDraft): { master?: BillReading; house?: BillReading } {
  if (!isVesselEntry(d)) return {};
  const m = d.manifest?.[0];
  const carrier = flat(m?.carrier?.code);

  const read = (master: boolean, raw: string, typedIssuer: string | undefined): BillReading => {
    const number = flat(raw);
    const typed = flat(typedIssuer);
    const prefix = /^[A-Z]{4}(?=.)/.exec(number)?.[0];
    let issuer: string | undefined;
    let error: string | undefined;
    if (typed) {
      issuer = typed;
      if (!/^[A-Z]{4}$/.test(typed)) error = 'A SCAC is 4 letters';
    } else if (prefix && (number.length > 12 || (master && prefix === carrier))) issuer = prefix;
    else if (master && prefix && carrier) error = `The bill starts with ${prefix} but the carrier is ${carrier}. Who issued it?`;
    else if (master && /^[A-Z]{4}$/.test(carrier)) issuer = carrier;
    else error = 'Required for a vessel entry';
    const rest = issuer && number.startsWith(issuer) && number.length > 4 ? number.slice(4) : number;
    if (!error && rest.length > 12) error = 'The bill number is too long: CBP takes 12 characters after the issuer code';
    return { ...(issuer && { issuer }), number: rest, ...(error && { error }) };
  };

  const mBOL = flat(m?.bill?.mBOL);
  const hBOL = flat(m?.bill?.hBOL);
  const master = mBOL ? read(true, mBOL, m?.bill?.issuerCode) : undefined;
  // The same number is the same bill unless another company issued it.
  const repeated = hBOL === mBOL && !flat(m?.bill?.houseIssuerCode);
  const house = hBOL && !repeated ? read(false, hBOL, m?.bill?.houseIssuerCode) : undefined;
  const same = !!house && house.number === master?.number && house.issuer === master?.issuer;
  return { ...(master && { master }), ...(house && !same && { house }) };
}
