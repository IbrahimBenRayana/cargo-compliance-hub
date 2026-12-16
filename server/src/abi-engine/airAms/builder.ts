/**
 * House air waybill messages to ACE Air Manifest: FRI, FRC, FRX and FSQ.
 *
 * Line order: Message Types, Amendment 2.0 (Nov 2016). Field rules: Line
 * Identifiers (Feb 23 2026). Codes: Appendix A (Aug 12 2025). Required house
 * data: 19 CFR 122.48a(d)(2). Each refusal names the field and, where there
 * is one, the CBP error code it prevents (docs/specs/air-ams-native.md).
 *
 * All issues are collected before throwing, so the app can show every
 * problem at once (the in-bond builder's pattern). Warnings never block.
 */
import { AMENDMENT_CODES, FSQ_CODES } from './codes.js';
import { isCbpDomesticAirport } from './airports.js';
import {
  AWB_PREFIX,
  AWB_SERIAL,
  HAWB_NUMBER,
  awbCheckDigitOk,
  formatAwbLine,
  isIataPrefix,
  normaliseHawb,
} from './awb.js';
import { CamirCodecError, alphanumericOnly, formatCamirDate, sanitizeText, wrapText } from './codec.js';
import { computeInbondCheckDigit } from '../inbond/checkDigit.js';

export interface AirParty {
  name: string;
  street?: string;
  city: string;
  state?: string;
  country: string;
  postal?: string;
  phone?: string;
}

export interface AirArrival {
  carrier: string;
  flight: string;
  /** NNAAA (25OCT) or YYYY-MM-DD. */
  date: string;
  /** Part arrival reference of a split shipment, as the carrier assigned it. */
  partRef?: string;
}

export type AirTransfer =
  | { cancel: true }
  | {
      cancel?: false;
      destination: string;
      /** D domestic, I international (export), R foreign cargo remaining on board. */
      type: 'D' | 'I' | 'R';
      onwardCarrier?: string;
      bondedCarrierId?: string;
      premises?: string;
      inbondNumber?: string;
    };

export interface AirShipmentDescription {
  originCountry?: string;
  value?: string | number;
  currency?: string;
  /** HTS numbers, 6 to 10 digits; the first is on the CSD line. */
  hts?: string[];
}

export interface HouseWaybillInput {
  mawb: { prefix: string; serial: string };
  hawb: string;
  trackingId?: string;
  /** Cargo control location as the carrier reported it (FSC/10); send with arrival. */
  ccl?: { airport: string; carrier: string };
  arrival?: AirArrival;
  originAirport: string;
  /** Only as reported by the incoming carrier (FSC/10); house filers otherwise omit it. */
  permitToProceed?: { airport: string; date: string };
  pieces: number;
  weightCode: 'K' | 'L';
  weight: string | number;
  description: string;
  shipper?: AirParty;
  consignee?: AirParty;
  transfer?: AirTransfer;
  shipmentDescription?: AirShipmentDescription;
  fda?: boolean;
}

export interface Amendment {
  code: string;
  explanation?: string;
}

export interface AirIssue {
  field: string;
  message: string;
  /** The CBP error code this check prevents, when there is one. */
  cbpError?: string;
}

export interface BuiltAirMessage {
  smi: 'FRI' | 'FRC' | 'FRX' | 'FSQ';
  lines: string[];
  /** PPP-SSSSSSSS-HAWB: the key CBP's answers are matched on. */
  awbKey: string;
  warnings: AirIssue[];
}

export class AirAmsValidationError extends Error {
  constructor(readonly issues: AirIssue[]) {
    super(`air waybill message has ${issues.length} problem(s): ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`);
    this.name = 'AirAmsValidationError';
  }
}

const MAX_DESCRIPTION_LINES = 14; // WBL line + 13 continuation lines
const LINE_TEXT = 35;

class Collector {
  issues: AirIssue[] = [];
  warnings: AirIssue[] = [];
  fail(field: string, message: string, cbpError?: string) {
    this.issues.push({ field, message, cbpError });
  }
  warn(field: string, message: string, cbpError?: string) {
    this.warnings.push({ field, message, cbpError });
  }
  throwIfAny() {
    if (this.issues.length > 0) throw new AirAmsValidationError(this.issues);
  }
}

// ── field checks ──────────────────────────────────────────────────────────

function checkAwb(c: Collector, mawb: { prefix: string; serial: string }, hawb: string | undefined) {
  const prefix = (mawb.prefix ?? '').toUpperCase();
  const serial = (mawb.serial ?? '').replace(/\D/g, '');
  if (!AWB_PREFIX.test(prefix)) {
    c.fail('mawb.prefix', 'The air waybill prefix must be 3 digits (IATA), 3 letters (ICAO) or a CBP carrier code.', '023');
  }
  if (!AWB_SERIAL.test(serial)) {
    c.fail('mawb.serial', 'The air waybill serial must be 8 digits.', '024');
  } else if (isIataPrefix(prefix) && !awbCheckDigitOk(serial)) {
    c.warn(
      'mawb.serial',
      `The last digit of ${serial} is not the mod-7 check digit (expected ${Number(serial.slice(0, 7)) % 7}). Check the master air waybill number.`,
    );
  }
  if (hawb !== undefined) {
    if (!HAWB_NUMBER.test(hawb)) {
      c.fail('hawb', 'The house air waybill number must be 1 to 12 letters or digits, exactly as printed.', '025');
    } else if (hawb === 'M') {
      c.fail('hawb', 'A house number of "M" is read by CBP as the master (consolidation) identifier.', '025');
    }
  }
  return { prefix, serial };
}

function checkCarrier(c: Collector, field: string, value: string) {
  const v = value.toUpperCase();
  if (!/^[A-Z0-9]{2,3}$/.test(v)) {
    c.fail(field, 'The carrier code must be the 2-character IATA or 3-letter ICAO airline code.', '021');
  } else if (v.length === 2 && /\d$/.test(v)) {
    c.fail(field, 'CBP does not accept a 2-character airline code ending in a digit; use the 3-letter ICAO code.', '021');
  } else if (v.length === 3 && !/^([A-Z]{3}|[A-Z]\d{2})$/.test(v)) {
    c.fail(field, 'A 3-character carrier code must be 3 letters (ICAO) or a CBP-assigned code (letter, digit, digit).', '021');
  }
  return v;
}

function normaliseFlight(c: Collector, field: string, value: string): string {
  let v = value.toUpperCase().replace(/\s/g, '');
  const m = /^(\d{1,4})([A-Z]?)$/.exec(v);
  if (!m) {
    c.fail(field, 'The flight number must be 3 or 4 digits, optionally followed by one letter (e.g. 123, 0818, 123A).', '030');
    return v;
  }
  v = m[1].padStart(3, '0') + m[2];
  return v;
}

function camirDate(c: Collector, field: string, value: string, cbpError?: string): string {
  try {
    return formatCamirDate(value);
  } catch (err) {
    c.fail(field, err instanceof CamirCodecError ? err.message : 'Invalid date.', cbpError);
    return '';
  }
}

function checkUsAirport(c: Collector, field: string, value: string, cbpError: string): string {
  const v = (value ?? '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(v)) c.fail(field, 'Use the 3-letter airport code.', cbpError);
  else if (!isCbpDomesticAirport(v)) c.fail(field, `${v} is not a CBP airport in CAMIR-Air Appendix A.`, cbpError);
  return v;
}

/** Free text into a field of at most `max` characters, refusing (not truncating) when too long. */
function text(c: Collector, field: string, value: string | undefined, max: number, opts: { required?: boolean; cbpError?: string } = {}) {
  const v = sanitizeText(value ?? '');
  if (!v) {
    if (opts.required) c.fail(field, 'Required.', opts.cbpError);
    return '';
  }
  if (v.length > max) c.fail(field, `At most ${max} characters (${v.length} given); CBP would cut it off.`, opts.cbpError);
  return v;
}

// ── lines ─────────────────────────────────────────────────────────────────

function partyLines(c: Collector, id: 'SHP' | 'CNE', field: string, p: AirParty): string[] {
  const codes = id === 'SHP' ? { name: '151', street: '152', city: '153', state: '154', country: '155', postal: '156', phone: '' }
    : { name: '161', street: '162', city: '163', state: '164', country: '165', postal: '166', phone: '167' };
  const name = text(c, `${field}.name`, p.name, 35, { required: true, cbpError: codes.name });
  const street = text(c, `${field}.street`, p.street, 35, { cbpError: codes.street });
  const city = text(c, `${field}.city`, p.city, 17, { required: true, cbpError: codes.city });
  const state = alphanumericOnly(p.state ?? '');
  if (state.length > 9) c.fail(`${field}.state`, 'At most 9 characters.', codes.state);
  const country = (p.country ?? '').toUpperCase().trim();
  if (!/^[A-Z]{2}$/.test(country)) c.fail(`${field}.country`, 'Use the 2-letter ISO country code.', codes.country);
  const postal = alphanumericOnly(p.postal ?? '');
  if (postal.length > 9) c.fail(`${field}.postal`, 'At most 9 letters or digits.', codes.postal);
  const phone = (p.phone ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (phone.length > 14) c.fail(`${field}.phone`, 'At most 14 characters; hyphens may be used.', codes.phone || undefined);

  let countryLine = `/${country}`;
  if (postal || phone) countryLine += `/${postal}`;
  if (phone) countryLine += `/${phone}`;
  return [`${id}/${name}`, `/${street}`, state ? `/${city}/${state}` : `/${city}`, countryLine];
}

function transferLine(c: Collector, t: AirTransfer, arrivalAirport: string | undefined, ptpAirport: string | undefined): string {
  if (t.cancel) return 'TRN/000';
  const dest = checkUsAirport(c, 'transfer.destination', t.destination, '171');
  if (!['D', 'I', 'R'].includes(t.type)) c.fail('transfer.type', 'Use D (domestic), I (international) or R (remaining on board).', '172');
  if (t.onwardCarrier && t.bondedCarrierId) {
    c.fail('transfer.onwardCarrier', 'Give either the onward air carrier or the bonded carrier id, not both.', '103');
  }
  if (t.premises && t.inbondNumber) {
    c.fail('transfer.premises', 'Give either the bonded premises or the in-bond control number, not both.', '103');
  }
  let carrier = '';
  if (t.onwardCarrier) carrier = checkCarrier(c, 'transfer.onwardCarrier', t.onwardCarrier);
  if (t.bondedCarrierId) {
    carrier = t.bondedCarrierId.toUpperCase();
    if (!/^(\d{2}-\d{7}[A-Z0-9]{2}|\d{3}-\d{2}-\d{4}|\d{6}-\d{5})$/.test(carrier)) {
      c.fail('transfer.bondedCarrierId', 'Use NN-NNNNNNNAA, NN-NNNNNNNNN, NNN-NN-NNNN or NNNNNN-NNNNN, hyphens included.', '103');
    }
  }
  let last = '';
  if (t.premises) {
    last = t.premises.toUpperCase();
    if (!/^[A-Z0-9]{2,4}$/.test(last)) c.fail('transfer.premises', 'Use the 4-character FIRMS code or the airline code.', '176');
  }
  if (t.inbondNumber) {
    last = t.inbondNumber.replace(/\D/g, '');
    if (!/^\d{9}$/.test(last)) {
      c.fail('transfer.inbondNumber', 'The in-bond control number must be 9 digits.', '174');
    } else if (Number(last[8]) !== computeInbondCheckDigit(last.slice(0, 8))) {
      c.fail('transfer.inbondNumber', `The last digit must be the mod-7 check digit (${computeInbondCheckDigit(last.slice(0, 8))}).`, '174');
    }
  }
  // A house in-bond needs the 9-digit in-bond number (TRN Note 6). A transfer
  // to the arrival or permit-to-proceed airport is local, not in-bond (Note 2).
  const isInbond = !!arrivalAirport && dest !== arrivalAirport && dest !== ptpAirport;
  if (!t.inbondNumber && (isInbond || t.type === 'I')) {
    c.fail('transfer.inbondNumber', 'A house in-bond transfer needs the 9-digit in-bond control number.', '174');
  }
  let line = `TRN/${dest}-${t.type}`;
  if (carrier || last) line += `/${carrier}`;
  if (last) line += `/${last}`;
  return line;
}

function shipmentDescriptionLines(c: Collector, d: AirShipmentDescription): string[] {
  const origin = (d.originCountry ?? '').toUpperCase().trim();
  if (origin && !/^[A-Z]{2}$/.test(origin)) c.fail('shipmentDescription.originCountry', 'Use the 2-letter ISO country code.', '181');
  const value = d.value === undefined || d.value === '' ? '' : String(d.value).replace(/[,\s]/g, '');
  if (value) {
    if (!/^\d{1,12}$/.test(value) || Number(value) === 0) {
      c.fail('shipmentDescription.value', 'The declared value is whole currency units, 1 to 12 digits, not zero.', '104');
    }
  }
  const currency = (d.currency ?? '').toUpperCase().trim();
  if (currency && !/^[A-Z]{3}$/.test(currency)) c.fail('shipmentDescription.currency', 'Use the 3-letter ISO currency code.', '186');
  if (value && !currency) c.fail('shipmentDescription.currency', 'Give the currency of the declared value.', '186');
  const hts = (d.hts ?? []).map((h) => h.replace(/\D/g, '')).filter(Boolean);
  // CSD Note 1: the HTS is required whenever a CSD is sent for a non-express bill.
  if (hts.length === 0) c.fail('shipmentDescription.hts', 'An HTS number (6 to 10 digits) is required when a CBP shipment description is sent.', '104');
  hts.forEach((h, i) => {
    if (!/^\d{6,10}$/.test(h)) c.fail(`shipmentDescription.hts.${i}`, 'An HTS number must be 6 to 10 digits.', '183');
  });
  if (hts.length > 10) c.fail('shipmentDescription.hts', 'At most 10 HTS numbers.', '104');
  const head = `CSD/${origin}/${value}-${currency}${hts[0] ? `/${hts[0]}` : ''}`;
  return [head, ...hts.slice(1).map((h) => `/${h}`)];
}

function amendmentLine(c: Collector, a: Amendment | undefined): string {
  const code = (a?.code ?? '').padStart(2, '0');
  if (!a?.code || !AMENDMENT_CODES[code]) {
    c.fail('amendment.code', 'Choose a reason for amendment code from CBP Appendix A (01 to 21).', '013');
    return 'RFA/';
  }
  const explanation = sanitizeText(a.explanation ?? '');
  if (explanation.length > 20) c.fail('amendment.explanation', 'At most 20 characters.', '005');
  return explanation ? `RFA/${code}/${explanation}` : `RFA/${code}`;
}

function cclAndArrival(c: Collector, input: { ccl?: { airport: string; carrier: string }; arrival?: AirArrival }) {
  const lines: { ccl?: string; arr?: string; arrivalAirport?: string } = {};
  if (!!input.ccl !== !!input.arrival) {
    c.fail(input.ccl ? 'arrival' : 'ccl', 'Send the cargo control location and the arrival flight together, or neither (house filers may omit both until the carrier reports them).', '008');
  }
  if (input.ccl) {
    const airport = checkUsAirport(c, 'ccl.airport', input.ccl.airport, '020');
    const operator = (input.ccl.carrier ?? '').toUpperCase();
    if (!/^[A-Z0-9]{2,4}$/.test(operator)) c.fail('ccl.carrier', 'The cargo terminal operator is the carrier code CBP reported.', '022');
    lines.ccl = `${airport}${operator}`;
    lines.arrivalAirport = airport;
  }
  if (input.arrival) {
    const carrier = checkCarrier(c, 'arrival.carrier', input.arrival.carrier);
    const flight = normaliseFlight(c, 'arrival.flight', input.arrival.flight);
    const date = camirDate(c, 'arrival.date', input.arrival.date, '029');
    let arr = `ARR/${carrier}${flight}/${date}`;
    if (input.arrival.partRef) {
      const part = input.arrival.partRef.toUpperCase();
      if (!/^[A-Z]$/.test(part)) c.fail('arrival.partRef', 'The part arrival reference is one letter.', '129');
      arr += `-${part}`;
    }
    lines.arr = arr;
  }
  return lines;
}

// ── messages ──────────────────────────────────────────────────────────────

function buildReport(smi: 'FRI' | 'FRC', input: HouseWaybillInput, amendment?: Amendment): BuiltAirMessage {
  const c = new Collector();
  const hawb = normaliseHawb(input.hawb ?? '');
  const { prefix, serial } = checkAwb(c, input.mawb, hawb);
  const { ccl, arr, arrivalAirport } = cclAndArrival(c, input);

  // WBL (MLI-9)
  const origin = (input.originAirport ?? '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(origin)) c.fail('originAirport', 'Use the 3-letter code of the foreign airport where air carriage began.', '026');
  else if (isCbpDomesticAirport(origin)) c.fail('originAirport', `${origin} is a U.S. airport; the airport of origin is the foreign airport where air carriage began.`, '026');
  let ptp = '';
  let ptpDate = '';
  if (input.permitToProceed) {
    ptp = checkUsAirport(c, 'permitToProceed.airport', input.permitToProceed.airport, '027');
    ptpDate = camirDate(c, 'permitToProceed.date', input.permitToProceed.date, '034');
    if (arrivalAirport && ptp === arrivalAirport) c.fail('permitToProceed.airport', 'The permit to proceed destination cannot be the arrival airport.', '028');
  }
  const pieces = Number(input.pieces);
  if (!Number.isInteger(pieces) || pieces < 1 || pieces > 99999) {
    c.fail('pieces', 'Pieces must be a whole number from 1 to 99999 (smallest external packing unit).', '131');
  }
  if (input.weightCode !== 'K' && input.weightCode !== 'L') c.fail('weightCode', 'Use K (kilos) or L (pounds).', '132');
  const weight = String(input.weight ?? '').trim();
  if (!/^\d+(\.\d{1,3})?$/.test(weight) || weight.length > 7 || Number(weight) <= 0) {
    c.fail('weight', 'Weight must be greater than zero, at most 7 characters, up to 3 decimals (e.g. 2.125).', '133');
  }
  const description = sanitizeText(input.description ?? '');
  const descLines = wrapText(description, LINE_TEXT);
  if (!description) c.fail('description', 'A precise cargo description (or a 6-digit HTS number) is required.', '548');
  if (descLines.length > MAX_DESCRIPTION_LINES) {
    c.fail('description', `At most ${MAX_DESCRIPTION_LINES * LINE_TEXT} characters (14 lines of 35).`, '134');
  }
  const wbl = [`WBL/${origin}${ptp}/T${pieces}/${input.weightCode}${weight}/${descLines[0] ?? ''}${ptpDate ? `/${ptpDate}` : ''}`,
    ...descLines.slice(1).map((d) => `/${d}`)];

  // SHP, CNE: optional in CAMIR, but 19 CFR 122.48a(d)(2)(vi)-(vii) makes them mandatory for a house.
  const parties: string[] = [];
  if (input.shipper) {
    parties.push(...partyLines(c, 'SHP', 'shipper', input.shipper));
    if ((input.shipper.country ?? '').toUpperCase().trim() === 'US') {
      c.fail('shipper.country', 'The shipper must be the foreign vendor, supplier or manufacturer, at a foreign address (19 CFR 122.48a(d)(2)(vi)).', '549');
    }
  } else if (smi === 'FRI') {
    c.fail('shipper', 'Shipper name and address are required for a house air waybill (19 CFR 122.48a(d)(2)(vi)).', '549');
  }
  if (input.consignee) parties.push(...partyLines(c, 'CNE', 'consignee', input.consignee));
  else if (smi === 'FRI') c.fail('consignee', 'Consignee name and address are required for a house air waybill (19 CFR 122.48a(d)(2)(vii)).', '550');

  const tail: string[] = [];
  if (input.transfer) tail.push(transferLine(c, input.transfer, arrivalAirport, ptp || undefined));
  if (input.shipmentDescription) tail.push(...shipmentDescriptionLines(c, input.shipmentDescription));
  if (input.fda) tail.push('FDA');
  if (smi === 'FRC') tail.push(amendmentLine(c, amendment));

  const trackingId = input.trackingId ? sanitizeText(input.trackingId).replace(/\s/g, '') : undefined;
  if (trackingId && trackingId.length > 35) c.fail('trackingId', 'At most 35 characters.');

  c.throwIfAny();
  const lines = [
    smi,
    ...(ccl ? [ccl] : []),
    formatAwbLine({ prefix, serial, hawb, trackingId }, 'standard'),
    ...wbl,
    ...(arr ? [arr] : []),
    ...parties,
    ...tail,
  ];
  return { smi, lines, awbKey: `${prefix}-${serial}-${hawb}`, warnings: c.warnings };
}

/** FRI: report a house air waybill that has no active record in ACE. */
export function buildFri(input: HouseWaybillInput): BuiltAirMessage {
  return buildReport('FRI', input);
}

/** FRC: amend the house record (or establish it with a reason, FRC Note 1). */
export function buildFrc(input: HouseWaybillInput, amendment: Amendment): BuiltAirMessage {
  return buildReport('FRC', input, amendment);
}

export interface CancelInput {
  mawb: { prefix: string; serial: string };
  hawb: string;
  ccl?: { airport: string; carrier: string };
  arrival?: AirArrival;
  amendment: Amendment;
}

/** FRX: cancel the house record. CCL and ARR only once the carrier reported them (FRX Note 2). */
export function buildFrx(input: CancelInput): BuiltAirMessage {
  const c = new Collector();
  const hawb = normaliseHawb(input.hawb ?? '');
  const { prefix, serial } = checkAwb(c, input.mawb, hawb);
  const { ccl, arr } = cclAndArrival(c, input);
  const rfa = amendmentLine(c, input.amendment);
  c.throwIfAny();
  const lines = ['FRX', ...(ccl ? [ccl] : []), formatAwbLine({ prefix, serial, hawb }, 'standard'), ...(arr ? [arr] : []), rfa];
  return { smi: 'FRX', lines, awbKey: `${prefix}-${serial}-${hawb}`, warnings: c.warnings };
}

export interface QueryInput {
  mawb: { prefix: string; serial: string };
  hawb?: string;
  partRef?: string;
  /** House filers send FSQ without CCL (FSQ Note 1); allowed for completeness. */
  ccl?: { airport: string; carrier: string };
  code: string;
}

/** FSQ: ask CBP about a bill. Codes 01 to 06 (Line Identifiers, FSQ line). */
export function buildFsq(input: QueryInput): BuiltAirMessage {
  const c = new Collector();
  const hawb = input.hawb ? normaliseHawb(input.hawb) : undefined;
  const { prefix, serial } = checkAwb(c, input.mawb, hawb);
  if (hawb && /^[A-Z]$/.test(hawb) && !input.partRef) {
    c.fail('hawb', 'A one-letter house number reads as a part arrival reference in a status query.', '075');
  }
  const code = (input.code ?? '').padStart(2, '0');
  if (!FSQ_CODES[code]) c.fail('code', 'Status request code must be 01 to 06.', '075');
  let ccl: string | undefined;
  if (input.ccl) {
    ccl = `${checkUsAirport(c, 'ccl.airport', input.ccl.airport, '020')}${(input.ccl.carrier ?? '').toUpperCase()}`;
  }
  const partRef = input.partRef?.toUpperCase();
  if (partRef && !/^[A-Z]$/.test(partRef)) c.fail('partRef', 'The part arrival reference is one letter.', '129');
  c.throwIfAny();
  const lines = ['FSQ', ...(ccl ? [ccl] : []), formatAwbLine({ prefix, serial, hawb, partRef }, 'query'), `FSQ/${code}`];
  return { smi: 'FSQ', lines, awbKey: hawb ? `${prefix}-${serial}-${hawb}` : `${prefix}-${serial}`, warnings: c.warnings };
}
