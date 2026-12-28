/**
 * Air waybill messages to ACE Air Manifest: house, simple and master FRI,
 * FRC and FRX; express FXI, FXC and FXX; FSQ; FDM; FSN from trade.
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
  /** Pieces and weight boarded on this flight (split shipment, carrier only; MLI-11). */
  boarded?: AirBoarded;
}

export interface AirBoarded {
  pieces: number;
  weightCode: 'K' | 'L';
  weight: string | number;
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

/** Report (FRI/FRC) and express (FXI/FXC) messages; FRX/FXX cancel; FSQ query; FDM departure; FSN from trade. */
export type ReportSmi = 'FRI' | 'FRC' | 'FXI' | 'FXC';
export type CancelSmi = 'FRX' | 'FXX';
export type AirSmi = ReportSmi | CancelSmi | 'FSQ' | 'FDM' | 'FSN';

export interface BuiltAirMessage {
  smi: AirSmi;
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

function transferLine(
  c: Collector,
  t: AirTransfer,
  arrivalAirport: string | undefined,
  ptpAirport: string | undefined,
  opts: { awbDefaultsInbond?: boolean } = {},
): string {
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
  // A simple or master bill with an IATA prefix defaults to its own AWB number.
  const isInbond = !!arrivalAirport && dest !== arrivalAirport && dest !== ptpAirport;
  if (!t.inbondNumber && !opts.awbDefaultsInbond && (isInbond || t.type === 'I')) {
    c.fail('transfer.inbondNumber', 'A house in-bond transfer needs the 9-digit in-bond control number.', '174');
  }
  let line = `TRN/${dest}-${t.type}`;
  if (carrier || last) line += `/${carrier}`;
  if (last) line += `/${last}`;
  return line;
}

interface DescriptionContext {
  level: WaybillLevel;
  express: boolean;
  entryType?: string;
}

function shipmentDescriptionLines(c: Collector, d: AirShipmentDescription, ctx: DescriptionContext = { level: 'house', express: false }): string[] {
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
  // CSD Note 3: the value in U.S. dollars is required for express. CBP's own B-9 example uses JPY, so warn.
  if (ctx.express && currency && currency !== 'USD') {
    c.warn('shipmentDescription.currency', 'CBP asks for the declared value in USD on an express consignment (CSD Note 3).', '186');
  }
  const hts = (d.hts ?? []).map((h) => h.replace(/\D/g, '')).filter(Boolean);
  if (hts.length === 0) {
    if (ctx.express) {
      // CSD Note 1: required on an express house when the CED entry type is 11 or 92.
      if (ctx.entryType && ['11', '92'].includes(ctx.entryType.padStart(2, '0'))) {
        c.fail('shipmentDescription.hts', `Entry type ${ctx.entryType} needs an 8- or 10-digit HTS number on the shipment description.`, '104');
      }
    } else if (ctx.level === 'house') {
      // CSD Note 1: the HTS is required whenever a CSD is sent for a non-express bill.
      c.fail('shipmentDescription.hts', 'An HTS number (6 to 10 digits) is required when a CBP shipment description is sent.', '104');
    } else {
      // Same rule, but CBP's own simple and master examples (B-8) send a CSD with no HTS.
      c.warn('shipmentDescription.hts', 'CBP asks for an HTS number when a shipment description is sent for a non-express bill (CSD Note 1).', '104');
    }
  }
  hts.forEach((h, i) => {
    if (ctx.express) {
      if (!/^(\d{8}|\d{10})$/.test(h)) c.fail(`shipmentDescription.hts.${i}`, 'An express bill needs a full 8- or 10-digit HTS number (CSD Note 2).', '183');
    } else if (!/^\d{6,10}$/.test(h)) c.fail(`shipmentDescription.hts.${i}`, 'An HTS number must be 6 to 10 digits.', '183');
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

interface ArrivalOptions {
  /** Simple and master bills come from the incoming carrier: CCL and ARR are mandatory. */
  required?: boolean;
  /** The short ARR form of FRX/FXX/FSN (MLI-13): no boarded quantity. */
  short?: boolean;
}

function cclAndArrival(c: Collector, input: { ccl?: { airport: string; carrier: string }; arrival?: AirArrival }, opts: ArrivalOptions = {}) {
  const lines: { ccl?: string; arr?: string; arrivalAirport?: string } = {};
  if (opts.required && !input.ccl && !input.arrival) {
    c.fail('ccl', 'The incoming carrier sends the cargo control location and the arrival flight on a simple or master air waybill.', '008');
  } else if (!!input.ccl !== !!input.arrival) {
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
    const b = input.arrival.boarded;
    if (b) {
      if (opts.short) c.fail('arrival.boarded', 'A cancellation or status notification carries no boarded quantity (MLI-13).', '121');
      else if (!input.arrival.partRef) c.fail('arrival.boarded', 'The boarded quantity goes with a part arrival reference (split shipment).', '129');
      const pieces = Number(b.pieces);
      if (!Number.isInteger(pieces) || pieces < 1 || pieces > 99999) c.fail('arrival.boarded.pieces', 'Boarded pieces must be a whole number from 1 to 99999.', '121');
      if (b.weightCode !== 'K' && b.weightCode !== 'L') c.fail('arrival.boarded.weightCode', 'Use K (kilos) or L (pounds).', '122');
      const weight = String(b.weight ?? '').trim();
      if (!/^\d+(\.\d{1,3})?$/.test(weight) || weight.length > 7) c.fail('arrival.boarded.weight', 'Boarded weight is a number, at most 7 characters.', '123');
      if (!opts.short) arr += `/B${pieces}/${b.weightCode}${weight}`;
    }
    lines.arr = arr;
  }
  return lines;
}

// ── messages ──────────────────────────────────────────────────────────────

/** House (under a master), simple (no house, carrier) or master (consolidation "-M", carrier). */
export type WaybillLevel = 'house' | 'simple' | 'master';

/** CBP entry detail of an express consignment house (MLI-14, FXI/FXC only). */
export type CbpEntryDetail = { cancel: true } | { cancel?: false; entryType: string; entryNumber?: string };

/** Express entry types (MLI-14) and those that need the entry number. */
export const EXPRESS_ENTRY_TYPES: Readonly<Record<string, string>> = {
  '11': 'Informal',
  '86': 'Section 321',
  '87': 'Headnotes, HTSUS (intangibles)',
  '91': 'Gifts',
  '92': 'Informal entry of U.S. goods returned',
  '93': 'Gifts, U.S. possessions',
  '94': 'Personal shipment',
};
const ENTRY_NUMBER_REQUIRED = ['11', '86', '92'];

/** Any air waybill a report or express message can carry. */
export interface AirWaybillInput extends Omit<HouseWaybillInput, 'hawb'> {
  level: WaybillLevel;
  /** House number; house level only. */
  hawb?: string;
  /** AGT: party nominated by the incoming carrier (simple and master only, MLI-15). */
  agent?: string;
  /** CED: express house only (FXI/FXC). */
  ced?: CbpEntryDetail;
}

const isExpress = (smi: AirSmi) => smi.startsWith('FX');

function checkWaybillAwb(c: Collector, level: WaybillLevel, mawb: { prefix: string; serial: string }, rawHawb: string | undefined) {
  if (level === 'house') {
    const hawb = normaliseHawb(rawHawb ?? '');
    return { ...checkAwb(c, mawb, hawb), hawb };
  }
  if (rawHawb && normaliseHawb(rawHawb)) {
    c.fail('hawb', `A ${level} air waybill has no house number; file the house separately under the master.`, '025');
  }
  return { ...checkAwb(c, mawb, undefined), hawb: undefined };
}

function awbLineFor(level: WaybillLevel, prefix: string, serial: string, hawb: string | undefined, trackingId?: string) {
  return formatAwbLine({ prefix, serial, hawb: level === 'house' ? hawb : undefined, consolidation: level === 'master', trackingId }, 'standard');
}

function keyFor(prefix: string, serial: string, hawb: string | undefined) {
  return hawb ? `${prefix}-${serial}-${hawb}` : `${prefix}-${serial}`;
}

function agentLine(c: Collector, level: WaybillLevel, agent: string | undefined): string | undefined {
  if (!agent) return undefined;
  const v = agent.toUpperCase().trim();
  if (level === 'house') {
    c.fail('agent', 'Only the incoming carrier nominates an agent, on the simple or master air waybill (MLI-15).', '102');
    return undefined;
  }
  // Air carrier code (2-3), FIRMS code (4) or an entry filer's 7-character ACE Air id.
  if (!/^[A-Z0-9]{2,4}$|^[A-Z0-9]{7}$/.test(v)) {
    c.fail('agent', 'The agent is an air carrier code (2-3), a FIRMS code (4) or a 7-character ACE Air participant id.', '141');
  }
  return `AGT/${v}`;
}

function cedLine(c: Collector, smi: AirSmi, level: WaybillLevel, ced: CbpEntryDetail | undefined): string | undefined {
  if (!ced) return undefined;
  if (!isExpress(smi) || level !== 'house') {
    c.fail('ced', 'CBP entry detail is sent only on an express house air waybill (FXI/FXC, MLI-14).', '094');
    return undefined;
  }
  if (ced.cancel) {
    if (smi !== 'FXC') c.fail('ced', 'CED/000 cancels entry detail already on file, so it is sent on an FXC.', '093');
    return 'CED/000';
  }
  const type = (ced.entryType ?? '').padStart(2, '0');
  if (!EXPRESS_ENTRY_TYPES[type]) c.fail('ced.entryType', 'Use an express entry type: 11, 86, 87, 91, 92, 93 or 94.', '094');
  const number = (ced.entryNumber ?? '').toUpperCase().replace(/[\s-]/g, '');
  if (ENTRY_NUMBER_REQUIRED.includes(type) && !number) c.fail('ced.entryNumber', `Entry type ${type} needs the entry number.`, '090');
  if (number && !/^[A-Z0-9]{11}$/.test(number)) c.fail('ced.entryNumber', 'The entry number is 11 letters or digits.', '090');
  return number ? `CED/${type}/${number}` : `CED/${type}`;
}

function buildReport(smi: ReportSmi, input: AirWaybillInput, amendment?: Amendment): BuiltAirMessage {
  const c = new Collector();
  const level = input.level;
  const house = level === 'house';
  const express = isExpress(smi);
  const initial = smi === 'FRI' || smi === 'FXI';
  const { prefix, serial, hawb } = checkWaybillAwb(c, level, input.mawb, input.hawb);
  const { ccl, arr, arrivalAirport } = cclAndArrival(c, input, { required: !house });
  if (!house && input.arrival?.partRef && !input.arrival.boarded) {
    c.fail('arrival.boarded', 'A part arrival needs the pieces and weight boarded on this flight (MLI-11).', '121');
  }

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
  const boarded = input.arrival?.boarded;
  if (boarded && Number.isInteger(pieces) && Number(boarded.pieces) >= pieces) {
    c.fail('arrival.boarded.pieces', 'Boarded pieces must be fewer than the air waybill total; otherwise it is not a split.', '117');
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

  const agt = agentLine(c, level, input.agent);
  const ced = cedLine(c, smi, level, input.ced);

  // SHP, CNE: optional in CAMIR, but 19 CFR 122.48a(d)(2)(vi)-(vii) makes them mandatory for a house.
  const parties: string[] = [];
  if (input.shipper) {
    parties.push(...partyLines(c, 'SHP', 'shipper', input.shipper));
    if (house && (input.shipper.country ?? '').toUpperCase().trim() === 'US') {
      c.fail('shipper.country', 'The shipper must be the foreign vendor, supplier or manufacturer, at a foreign address (19 CFR 122.48a(d)(2)(vi)).', '549');
    }
  } else if (house && initial) {
    c.fail('shipper', 'Shipper name and address are required for a house air waybill (19 CFR 122.48a(d)(2)(vi)).', '549');
  }
  if (input.consignee) parties.push(...partyLines(c, 'CNE', 'consignee', input.consignee));
  else if (house && initial) c.fail('consignee', 'Consignee name and address are required for a house air waybill (19 CFR 122.48a(d)(2)(vii)).', '550');

  const tail: string[] = [];
  if (input.transfer) {
    const iataBill = !house && isIataPrefix(prefix);
    tail.push(transferLine(c, input.transfer, arrivalAirport, ptp || undefined, { awbDefaultsInbond: iataBill }));
  }
  if (input.shipmentDescription) {
    tail.push(...shipmentDescriptionLines(c, input.shipmentDescription, { level, express, entryType: input.ced && !input.ced.cancel ? input.ced.entryType : undefined }));
  } else if (express && house && initial) {
    c.warn('shipmentDescription', 'CBP answers an express house without a shipment description with FER 188, express record incomplete (Appendix B, B-10).', '188');
  }
  if (input.fda) tail.push('FDA');
  if (smi === 'FRC' || smi === 'FXC') tail.push(amendmentLine(c, amendment));

  const trackingId = input.trackingId ? sanitizeText(input.trackingId).replace(/\s/g, '') : undefined;
  if (trackingId && trackingId.length > 35) c.fail('trackingId', 'At most 35 characters.');

  c.throwIfAny();
  const lines = [
    smi,
    ...(ccl ? [ccl] : []),
    awbLineFor(level, prefix, serial, hawb, trackingId),
    ...wbl,
    ...(arr ? [arr] : []),
    ...(agt ? [agt] : []),
    ...(ced ? [ced] : []),
    ...parties,
    ...tail,
  ];
  return { smi, lines, awbKey: keyFor(prefix, serial, hawb), warnings: c.warnings };
}

/** FRI: report a house air waybill that has no active record in ACE. */
export function buildFri(input: HouseWaybillInput): BuiltAirMessage {
  return buildReport('FRI', { ...input, level: 'house' });
}

/** FRC: amend the house record (or establish it with a reason, FRC Note 1). */
export function buildFrc(input: HouseWaybillInput, amendment: Amendment): BuiltAirMessage {
  return buildReport('FRC', { ...input, level: 'house' }, amendment);
}

/**
 * FRI / FRC / FXI / FXC for any level: a simple or master air waybill from the
 * incoming carrier (CCL and ARR mandatory, AGT allowed), or a house. Express
 * (FX*) adds CED on a house (MST-3, MST-6).
 */
export function buildWaybillReport(smi: ReportSmi, input: AirWaybillInput, amendment?: Amendment): BuiltAirMessage {
  return buildReport(smi, input, amendment);
}

export interface CancelInput {
  mawb: { prefix: string; serial: string };
  hawb: string;
  ccl?: { airport: string; carrier: string };
  arrival?: AirArrival;
  amendment: Amendment;
}

export interface WaybillCancelInput extends Omit<CancelInput, 'hawb'> {
  level: WaybillLevel;
  hawb?: string;
}

function buildCancel(smi: CancelSmi, input: WaybillCancelInput): BuiltAirMessage {
  const c = new Collector();
  const { prefix, serial, hawb } = checkWaybillAwb(c, input.level, input.mawb, input.hawb);
  const { ccl, arr } = cclAndArrival(c, input, { required: input.level !== 'house', short: true });
  const rfa = amendmentLine(c, input.amendment);
  c.throwIfAny();
  const lines = [smi, ...(ccl ? [ccl] : []), awbLineFor(input.level, prefix, serial, hawb), ...(arr ? [arr] : []), rfa];
  return { smi, lines, awbKey: keyFor(prefix, serial, hawb), warnings: c.warnings };
}

/** FRX: cancel the house record. CCL and ARR only once the carrier reported them (FRX Note 2). */
export function buildFrx(input: CancelInput): BuiltAirMessage {
  return buildCancel('FRX', { ...input, level: 'house' });
}

/** FRX / FXX for any level; a split part is cancelled by its part arrival reference on ARR (B-12). */
export function buildWaybillCancel(smi: CancelSmi, input: WaybillCancelInput): BuiltAirMessage {
  return buildCancel(smi, input);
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
  // FSQ/06 lists the houses under the master given (MLI-29), so it names the master alone.
  if (code === '06' && hawb) c.fail('code', 'FSQ/06 lists the houses under a master: send the master air waybill number without a house number.', '075');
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

// ── FDM: flight departure ("wheels-up"), carrier only (MST-11, MLI-23) ────

export interface DepartureInput {
  /** The carrier sending the FDM; must be the carrier on the flight (MST-11 Note 1). Never a default. */
  carrier: string;
  flight: string;
  /** Scheduled arrival at the first U.S. airport: NNAAA or YYYY-MM-DD. */
  scheduledArrival: string;
  /** Actual liftoff from the last foreign airport, GMT/UTC. */
  liftoff: Date | string;
  /** Code share: the carrier and flight actually carrying the freight (DEP Note 2). */
  actual?: { carrier: string; flight: string };
}

function departureFlight(c: Collector, field: string, value: string): string {
  const v = (value ?? '').toUpperCase().replace(/\s/g, '');
  if (!/^\d{3,4}[A-Z]?$/.test(v)) c.fail(field, 'The flight number is NNN, NNNA, NNNN or NNNNA (e.g. 325, 0818, 123A).', '007');
  return v;
}

/** FDM: tell CBP the flight has left its last foreign airport. `now` guards against a future liftoff (DEP Note 1). */
export function buildFdm(input: DepartureInput, now: Date = new Date()): BuiltAirMessage {
  const c = new Collector();
  const carrier = checkCarrier(c, 'carrier', input.carrier ?? '');
  const flight = departureFlight(c, 'flight', input.flight);
  const arrival = camirDate(c, 'scheduledArrival', input.scheduledArrival, '029');
  const liftoff = input.liftoff instanceof Date ? input.liftoff : new Date(input.liftoff);
  let liftoffText = '';
  if (Number.isNaN(liftoff.getTime())) {
    c.fail('liftoff', 'Give the actual liftoff date and time (GMT/UTC).', '051');
  } else {
    if (liftoff.getTime() > now.getTime()) {
      c.fail('liftoff', 'The liftoff time is in the future: send the FDM only after the flight has departed (DEP Note 1).', '051');
    }
    const hhmm = `${String(liftoff.getUTCHours()).padStart(2, '0')}${String(liftoff.getUTCMinutes()).padStart(2, '0')}`;
    liftoffText = `${formatCamirDate(liftoff.toISOString().slice(0, 10))}${hhmm}`;
  }
  let actual = '';
  if (input.actual) {
    actual = `/${checkCarrier(c, 'actual.carrier', input.actual.carrier)}${departureFlight(c, 'actual.flight', input.actual.flight)}`;
  }
  c.throwIfAny();
  const dep = `DEP/${carrier}${flight}/${arrival}/${liftoffText}${actual}`;
  return { smi: 'FDM', lines: ['FDM', dep], awbKey: departureKey(carrier, flight, arrival), warnings: c.warnings };
}

/** Correlation key for an FDM: FER answers it with the flight data, not an air waybill (DEP Note 1). */
export function departureKey(carrier: string, flight: string, arrivalDate: string): string {
  return `FDM-${carrier}${flight}-${arrivalDate}`;
}

// ── FSN from trade: ASN status (MST-9, MLI-25) ────────────────────────────

/** ASN codes CBP accepts from trade (MLI-25 Note 1). */
export const TRADE_ASN_CODES: Readonly<Record<string, string>> = {
  '3': 'In-bond arrived',
  '4': 'Local transfer arrived',
  '7': 'In-bond exported',
};

export interface TradeStatusInput {
  level: WaybillLevel;
  mawb: { prefix: string; serial: string };
  hawb?: string;
  ccl: { airport: string; carrier: string };
  arrival: AirArrival;
  code: '3' | '4' | '7' | string;
  explanation?: string;
}

/** FSN with ASN: a carrier or deconsolidator reports an in-bond arrival or export, or a local transfer arrival. */
export function buildTradeFsn(input: TradeStatusInput): BuiltAirMessage {
  const c = new Collector();
  const { prefix, serial, hawb } = checkWaybillAwb(c, input.level, input.mawb, input.hawb);
  const { ccl, arr } = cclAndArrival(c, input, { required: true, short: true });
  const code = String(input.code ?? '');
  if (!TRADE_ASN_CODES[code]) c.fail('code', 'Use ASN 3 (in-bond arrived), 4 (local transfer arrived) or 7 (in-bond exported).', '081');
  const explanation = sanitizeText(input.explanation ?? '');
  if (explanation.length > 20) c.fail('explanation', 'At most 20 characters.', '006');
  c.throwIfAny();
  // MLI-25 lists no separator between the status code and the explanation.
  const lines = ['FSN', ccl!, awbLineFor(input.level, prefix, serial, hawb), arr!, `ASN${code}${explanation}`];
  return { smi: 'FSN', lines, awbKey: keyFor(prefix, serial, hawb), warnings: c.warnings };
}
