/**
 * CAMIR-Air message parser. Reads any ACE Air Import message into one typed
 * shape, line by line, per the Line Identifiers (Feb 23 2026) and the line
 * order in Message Types (Amendment 2.0). Lenient on purpose: an inbound
 * CBP message must never be lost because a field looks odd, so unknown lines
 * are kept in `unknown` rather than thrown.
 *
 * Positional lines (no identifier): CCL (the line after the SMI when it is a
 * 5 to 7 character airport + operator), AWB (the line after that), and ERF
 * (line 2 of a FER). Every other line starts with its 3-letter identifier,
 * except ASN ("ASN3") and FDA ("FDA"); a line starting with "/" continues
 * the line before it.
 */
import { parseAwbLine, type AwbLine } from './awb.js';
import { isSmi, type Smi } from './codec.js';

export interface CamirParty {
  name: string;
  street?: string;
  city?: string;
  state?: string;
  country?: string;
  postal?: string;
  phone?: string;
}

export interface CamirWaybill {
  origin: string;
  permitToProceedAirport?: string;
  pieces: number;
  weightCode: string;
  weight: string;
  description: string[];
  permitToProceedDate?: string;
}

export interface CamirArrival {
  carrier: string;
  flight: string;
  date: string;
  partRef?: string;
  boardedPieces?: number;
  boardedWeightCode?: string;
  boardedWeight?: string;
}

export interface CamirTransfer {
  /** TRN/000: cancel the last transfer. */
  cancel?: boolean;
  destination?: string;
  type?: string;
  /** Onward air carrier (2-3) or bonded carrier id (11-12, hyphenated). */
  carrier?: string;
  /** FIRMS code or airline premises (2-4). */
  premises?: string;
  /** 9-digit in-bond control number. */
  inbondNumber?: string;
  /** The fourth field as received, when it is neither of the above. */
  other?: string;
}

export interface CamirShipmentDescription {
  originCountry?: string;
  value?: string;
  currency?: string;
  hts: string[];
}

export interface CamirStatusNotification {
  action: string;
  pieces: number;
  date: string;
  time: string;
  entryType?: string;
  entryNumber?: string;
  remarks?: string;
}

export interface CamirDeparture {
  carrier: string;
  flight: string;
  scheduledArrival: string;
  liftoffDate: string;
  liftoffTime: string;
  actualCarrier?: string;
  actualFlight?: string;
}

export interface CamirError {
  code: string;
  text: string;
}

export interface CamirMessage {
  smi: Smi | string;
  ccl?: { airport: string; operator: string };
  awb?: AwbLine;
  /** FER line 2: the flight data as received or on file. */
  erf?: { carrier?: string; flight?: string; date?: string };
  waybill?: CamirWaybill;
  arrivals: CamirArrival[];
  agent?: string;
  ced?: string;
  /** FDM DEP line (MLI-23). */
  departure?: CamirDeparture;
  shipper?: CamirParty;
  consignee?: CamirParty;
  transfers: CamirTransfer[];
  shipmentDescription?: CamirShipmentDescription;
  fda: boolean;
  amendment?: { code: string; explanation?: string };
  csn?: CamirStatusNotification;
  asn?: { code: string; explanation?: string };
  errors: CamirError[];
  fsq?: string;
  fsc?: string;
  text: string[];
  /** FSC/10 detail: the air waybill information on file, as the carrier reported it. */
  onFile?: { waybill?: CamirWaybill; arrivals: CamirArrival[]; transfers: CamirTransfer[] };
  /** Lines we did not recognise, kept for the record. */
  unknown: string[];
}

const CCL_LINE = /^[A-Z]{3}[A-Z0-9]{2,4}$/;
const IDENTIFIED = /^([A-Z]{3})(\/|$)/;

interface Segment {
  id: string;
  line: string;
  continuations: string[];
}

/** "/12 VIRGINIA COURT" -> "12 VIRGINIA COURT"; "/" -> "". */
const cont = (line: string) => line.slice(1);
const emptyToUndefined = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);

export function parseCarrierFlight(value: string): { carrier: string; flight: string } | null {
  const m = /^([A-Z0-9]{2}[A-Z]?)(\d{3,4}[A-Z]?)$/.exec(value);
  return m ? { carrier: m[1], flight: m[2] } : null;
}

function parseWaybill(seg: Segment): CamirWaybill {
  const f = seg.line.split('/');
  const airports = f[1] ?? '';
  const pieces = /^T(\d+)$/.exec(f[2] ?? '');
  const weight = /^([A-Z])(.*)$/.exec(f[3] ?? '');
  return {
    origin: airports.slice(0, 3),
    permitToProceedAirport: emptyToUndefined(airports.slice(3)),
    pieces: pieces ? Number(pieces[1]) : NaN,
    weightCode: weight?.[1] ?? '',
    weight: weight?.[2] ?? '',
    description: [f[4] ?? '', ...seg.continuations.map(cont)].filter((d) => d !== ''),
    permitToProceedDate: emptyToUndefined(f[5]),
  };
}

function parseArrival(seg: Segment): CamirArrival {
  const f = seg.line.split('/');
  const cf = parseCarrierFlight(f[1] ?? '') ?? { carrier: f[1] ?? '', flight: '' };
  const [date, partRef] = (f[2] ?? '').split('-');
  const out: CamirArrival = { ...cf, date };
  if (partRef) out.partRef = partRef;
  const boarded = /^B(\d+)$/.exec(f[3] ?? '');
  if (boarded) out.boardedPieces = Number(boarded[1]);
  const bw = /^([A-Z])(.+)$/.exec(f[4] ?? '');
  if (bw) {
    out.boardedWeightCode = bw[1];
    out.boardedWeight = bw[2];
  }
  return out;
}

function parseParty(seg: Segment): CamirParty {
  const name = seg.line.slice(4);
  const c = seg.continuations.map(cont);
  // Street, city[/state], country[/postal[/phone]]; a sender that drops the
  // street line entirely leaves only city and country.
  const [street, cityLine, countryLine] = c.length >= 3 ? c : [undefined, c[0], c[1]];
  const [city, state] = (cityLine ?? '').split('/');
  const [country, postal, phone] = (countryLine ?? '').split('/');
  return {
    name,
    street: emptyToUndefined(street),
    city: emptyToUndefined(city),
    state: emptyToUndefined(state),
    country: emptyToUndefined(country),
    postal: emptyToUndefined(postal),
    phone: emptyToUndefined(phone),
  };
}

function parseTransfer(seg: Segment): CamirTransfer {
  const f = seg.line.split('/');
  if (f[1] === '000') return { cancel: true };
  const [destination, type] = (f[1] ?? '').split('-');
  const out: CamirTransfer = { destination, type: emptyToUndefined(type) };
  if (f[2]) out.carrier = f[2];
  const last = f[3];
  if (last) {
    if (/^\d{9}$/.test(last)) out.inbondNumber = last;
    else if (/^[A-Z0-9]{2,4}$/.test(last)) out.premises = last;
    else out.other = last;
  }
  return out;
}

function parseShipmentDescription(seg: Segment): CamirShipmentDescription {
  const f = seg.line.split('/');
  const [value, currency] = (f[2] ?? '').split('-');
  return {
    originCountry: emptyToUndefined(f[1]),
    value: emptyToUndefined(value),
    currency: emptyToUndefined(currency),
    hts: [f[3], ...seg.continuations.map(cont)].filter((h): h is string => !!h),
  };
}

function parseStatusNotification(line: string): CamirStatusNotification {
  // CBP's own Appendix B has "CSN//1A-20/...": drop an empty first field.
  const f = line.split('/').slice(1);
  if (f[0] === '') f.shift();
  const [action, pieces] = (f[0] ?? '').split('-');
  const when = /^(\d{2}[A-Z]{3})(\d{4})$/.exec(f[1] ?? '');
  const out: CamirStatusNotification = {
    action,
    pieces: Number(pieces),
    date: when?.[1] ?? f[1] ?? '',
    time: when?.[2] ?? '',
  };
  const rest = f.slice(2);
  // Entry data is a 2-digit entry type and the entry number; remarks follow
  // in their own field (HLD{port} or a FIRMS code for 1F, CSN Notes 1 and 2).
  if (rest.length > 0 && /^\d{2}[A-Z0-9]{1,15}$/.test(rest[0])) {
    out.entryType = rest[0].slice(0, 2);
    out.entryNumber = rest[0].slice(2);
    rest.shift();
  } else if (rest.length > 1 && rest[0] === '') {
    rest.shift();
  }
  if (rest.length > 0) out.remarks = rest.join('/');
  return out;
}

function parseDeparture(line: string): CamirDeparture {
  const [, flightPart = '', scheduledArrival = '', liftoff = '', actual = ''] = line.split('/');
  const cf = parseCarrierFlight(flightPart);
  const ac = actual ? parseCarrierFlight(actual) : null;
  return {
    carrier: cf?.carrier ?? '',
    flight: cf?.flight ?? flightPart,
    scheduledArrival,
    liftoffDate: liftoff.slice(0, 5),
    liftoffTime: liftoff.slice(5),
    actualCarrier: ac?.carrier,
    actualFlight: ac?.flight ?? emptyToUndefined(actual),
  };
}

function parseErf(line: string): CamirMessage['erf'] {
  const [flightPart, date] = line.split('/');
  const cf = flightPart ? parseCarrierFlight(flightPart) : null;
  return { carrier: cf?.carrier, flight: cf?.flight, date: emptyToUndefined(date) };
}

/** Parse one message (its lines, SMI first). */
export function parseCamirMessage(lines: string[]): CamirMessage {
  const [smi, ...rest] = lines;
  const msg: CamirMessage = { smi, arrivals: [], transfers: [], fda: false, errors: [], text: [], unknown: [] };
  if (!isSmi(smi)) msg.unknown.push(smi);
  const queryForm = smi === 'FSQ' || smi === 'FSC';

  let i = 0;
  if (smi === 'FER' && rest[i] !== undefined && !rest[i].includes('-')) msg.erf = parseErf(rest[i++]);
  if (rest[i] !== undefined && CCL_LINE.test(rest[i])) {
    msg.ccl = { airport: rest[i].slice(0, 3), operator: rest[i].slice(3) };
    i++;
  }
  if (rest[i] !== undefined && /^[A-Z0-9]{3}-/.test(rest[i])) {
    try {
      msg.awb = parseAwbLine(rest[i], queryForm ? 'query' : 'standard');
    } catch {
      msg.unknown.push(rest[i]);
    }
    i++;
  }

  // Group the remaining lines into segments with their continuation lines.
  const segments: Segment[] = [];
  for (const line of rest.slice(i)) {
    if (line.startsWith('/') && segments.length > 0) {
      segments[segments.length - 1].continuations.push(line);
      continue;
    }
    const asn = /^ASN(\d)(.*)$/.exec(line);
    const id = asn ? 'ASN' : IDENTIFIED.exec(line)?.[1];
    if (id) segments.push({ id, line, continuations: [] });
    else msg.unknown.push(line);
  }

  let afterFsc = false;
  for (const seg of segments) {
    const target = afterFsc && msg.onFile ? msg.onFile : msg;
    switch (seg.id) {
      case 'WBL':
        target.waybill = parseWaybill(seg);
        break;
      case 'ARR':
        target.arrivals.push(parseArrival(seg));
        break;
      case 'TRN':
        target.transfers.push(parseTransfer(seg));
        break;
      case 'AGT':
        msg.agent = seg.line.slice(4);
        break;
      case 'CED':
        msg.ced = seg.line.slice(4);
        break;
      case 'DEP':
        msg.departure = parseDeparture(seg.line);
        break;
      case 'SHP':
        msg.shipper = parseParty(seg);
        break;
      case 'CNE':
        msg.consignee = parseParty(seg);
        break;
      case 'CSD':
        msg.shipmentDescription = parseShipmentDescription(seg);
        break;
      case 'FDA':
        msg.fda = true;
        break;
      case 'RFA': {
        const [, code, ...explanation] = seg.line.split('/');
        msg.amendment = { code, explanation: emptyToUndefined(explanation.join('/')) };
        break;
      }
      case 'CSN':
        msg.csn = parseStatusNotification(seg.line);
        break;
      case 'ASN': {
        const m = /^ASN(\d)(.*)$/.exec(seg.line)!;
        msg.asn = { code: m[1], explanation: emptyToUndefined(m[2].replace(/^\//, '').trim()) };
        break;
      }
      case 'ERR': {
        const m = /^ERR\/(\d{3})(?:OK)?\s*(.*)$/.exec(seg.line);
        msg.errors.push(m ? { code: m[1], text: m[2].trim() } : { code: '', text: seg.line.slice(4) });
        break;
      }
      case 'FSQ':
        msg.fsq = seg.line.slice(4);
        break;
      case 'FSC':
        msg.fsc = seg.line.slice(4);
        if (msg.fsc === '10') {
          afterFsc = true;
          msg.onFile = { arrivals: [], transfers: [] };
        }
        break;
      case 'TXT':
        msg.text.push(seg.line.slice(4), ...seg.continuations.map(cont));
        break;
      default:
        msg.unknown.push(seg.line, ...seg.continuations);
    }
  }
  return msg;
}
