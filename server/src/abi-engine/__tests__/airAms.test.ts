/**
 * ACE Air Manifest (CAMIR-Air) engine tests. Golden fixtures are CBP's own
 * Appendix B v1.3 examples (fixtures/camirAirAppendixB.ts); field rules are
 * the Line Identifiers, Feb 23 2026; codes Appendix A, Aug 12 2025.
 */
import { describe, it, expect } from 'vitest';
import * as B from './fixtures/camirAirAppendixB.js';
import {
  wrapTypeB,
  unwrapTypeB,
  readMessages,
  splitMessages,
  cbpAirAddress,
  sanitizeText,
  wrapText,
  formatCamirDate,
  resolveCamirDate,
  CamirCodecError,
} from '../airAms/codec.js';
import { awbCheckDigitOk, parseAwbLine, formatAwbLine, parseAwbNumber, awbKey } from '../airAms/awb.js';
import { parseCamirMessage } from '../airAms/parser.js';
import {
  buildFri,
  buildFrc,
  buildFrx,
  buildFsq,
  AirAmsValidationError,
  type HouseWaybillInput,
  type AirIssue,
} from '../airAms/builder.js';
import { classifyAirMessage, applyAirEffect, stateOnSent, allowedHouseActions, type HouseState } from '../airAms/status.js';
import { isCbpDomesticAirport } from '../airAms/airports.js';

const issuesOf = (fn: () => unknown): AirIssue[] => {
  try {
    fn();
  } catch (err) {
    if (err instanceof AirAmsValidationError) return err.issues;
    throw err;
  }
  throw new Error('expected AirAmsValidationError');
};

/** Appendix B, B-4: the advance house FRI, as our input. */
const houseAdvance = (): HouseWaybillInput => ({
  mawb: { prefix: '999', serial: '12345678' },
  hawb: 'ABC123456789',
  originAirport: 'NRT',
  pieces: 10,
  weightCode: 'K',
  weight: '2.125',
  description: 'WIDGETS',
  shipper: { name: 'Speedy Manufacturing Ltd.', street: '12 Virginia Court', city: 'Taipei', country: 'TW' },
  consignee: { name: 'Total Line Intl', street: '2779 High Street', city: 'Los Angeles', country: 'US', postal: '90045', phone: '2135551212' },
});

// ── (a) codec ─────────────────────────────────────────────────────────────

describe('Type-B envelope (Appendix D)', () => {
  it('wraps trade-to-CBP exactly as D-1 lays it out', () => {
    const wire = wrapTypeB({ cbpAddress: 'WASUSCR', originator: 'ABCDEFG', lines: ['FSQ', '999-12345675-ABC1', 'FSQ/02'] });
    expect(wire).toBe('\r\n\x01WASUSCR\r\n.ABCDEFG \r\n\x02FSQ\r\n999-12345675-ABC1\r\nFSQ/02\r\n\x03');
  });

  it('uses the certification address for CERT and the production address for PROD', () => {
    expect(cbpAirAddress('CERT')).toBe('WASUSCR');
    expect(cbpAirAddress('PROD')).toBe('WASUCCR');
  });

  it('refuses a bad originator and control characters inside a line', () => {
    expect(() => wrapTypeB({ cbpAddress: 'WASUSCR', originator: 'SHORT', lines: ['FRI'] })).toThrow(CamirCodecError);
    expect(() => wrapTypeB({ cbpAddress: 'WASUSCR', originator: 'ABCDEFG', lines: ['FRI\r\nX'] })).toThrow(CamirCodecError);
  });

  it('unwraps a CBP-to-trade header (D-2): priority, our originator, CBP address, GMT stamp', () => {
    const raw = '\r\n\x01QK ABCDEFG\r\n.WASUSCR 01143015\r\n\x02FSN\r\nMIAKLM\r\n999-23234376\r\nARR/KLM325/01APR\r\nCSN/1C-20/01APR1430/0158232873876\r\n\x03';
    const m = unwrapTypeB(raw);
    expect(m).toMatchObject({ priority: 'QK', address: 'ABCDEFG', sender: 'WASUSCR', timestamp: '01143015' });
    expect(m.lines).toEqual(B.FSN_GENERAL_EXAM);
  });

  it('round-trips every Appendix B example through wrap and unwrap, CRLF or LF', () => {
    for (const [name, lines] of Object.entries(B.ALL_EXAMPLES)) {
      const wire = wrapTypeB({ cbpAddress: 'WASUSCR', originator: 'ABCDEFG', lines });
      expect(unwrapTypeB(wire).lines, name).toEqual(lines);
      expect(unwrapTypeB(wire.replace(/\r\n/g, '\n')).lines, `${name} (LF)`).toEqual(lines);
    }
  });

  it('reads bare text with no header (a test harness or converted MQ payload)', () => {
    expect(unwrapTypeB(B.FRX_SIMPLE.join('\n')).lines).toEqual(B.FRX_SIMPLE);
  });

  it('splits a run of messages (CBP answers FSQ/05 with several FSC messages, B-15 to B-17)', () => {
    const run = splitMessages(B.FSC_SINGLE_BILL_RUN);
    expect(run).toHaveLength(5);
    expect(run.map((m) => m[4])).toEqual(['FSC/08', 'FSC/04', 'FSC/07', 'FSC/09', 'FSC/10']);
  });

  it('reads several concatenated Type-B messages from one payload', () => {
    const two = wrapTypeB({ cbpAddress: 'WASUSCR', originator: 'ABCDEFG', lines: B.FSN_GENERAL_EXAM })
      + wrapTypeB({ cbpAddress: 'WASUSCR', originator: 'ABCDEFG', lines: B.FSN_EXAM_DONE });
    expect(readMessages(two).map((m) => m.lines)).toEqual([B.FSN_GENERAL_EXAM, B.FSN_EXAM_DONE]);
  });
});

describe('free text and dates', () => {
  it('replaces "/" with a space (Message Overview) and drops non-Cargo-IMP characters', () => {
    expect(sanitizeText('shoes/socks, "red" #5: a=b*c > d')).toBe('SHOES SOCKS RED 5 A B C D');
    expect(sanitizeText('Johnson & Sons')).toBe('JOHNSON AND SONS');
    expect(sanitizeText('Müller Straße 3')).toBe('MULLER STRASSE 3');
    expect(sanitizeText('Morrison Express Corp. Ltd.')).toBe('MORRISON EXPRESS CORP. LTD.');
  });

  it('wraps a description at word boundaries into 35-character lines', () => {
    const lines = wrapText('MENS COTTON KNITTED T SHIRTS AND LADIES WOVEN BLOUSES PACKED IN CARTONS', 35);
    expect(lines.every((l) => l.length <= 35)).toBe(true);
    expect(lines.join(' ')).toBe('MENS COTTON KNITTED T SHIRTS AND LADIES WOVEN BLOUSES PACKED IN CARTONS');
  });

  it('formats NNAAA dates (10DEC) from ISO and validates NNAAA input', () => {
    expect(formatCamirDate('2026-12-10')).toBe('10DEC');
    expect(formatCamirDate(new Date(Date.UTC(2027, 0, 5)))).toBe('05JAN');
    expect(formatCamirDate('25oct')).toBe('25OCT');
    expect(() => formatCamirDate('31FEB')).toThrow();
    expect(() => formatCamirDate('2026-02-30')).toThrow();
  });

  it('places a yearless CBP date in the year closest to now', () => {
    expect(resolveCamirDate('02JAN', new Date(Date.UTC(2026, 11, 30))).toISOString().slice(0, 10)).toBe('2027-01-02');
    expect(resolveCamirDate('28DEC', new Date(Date.UTC(2027, 0, 3))).toISOString().slice(0, 10)).toBe('2026-12-28');
  });
});

describe('air waybill numbers (MLI-5 to MLI-8, Appendix A 023 to 025)', () => {
  it('checks the mod-7 check digit', () => {
    expect(awbCheckDigitOk('12345675')).toBe(true); // 1234567 mod 7 = 5
    expect(awbCheckDigitOk('12345678')).toBe(false); // CBP's own Appendix B serial
    expect(awbCheckDigitOk('1234567')).toBe(false);
  });

  it('reads typed AWB numbers with spaces or hyphens', () => {
    expect(parseAwbNumber('999 1234 5675')).toEqual({ prefix: '999', serial: '12345675' });
    expect(parseAwbNumber('KLM-12345675')).toEqual({ prefix: 'KLM', serial: '12345675' });
    expect(parseAwbNumber('99-12345675')).toBeNull();
  });

  it('parses the standard and the query forms differently (M is a part reference in FSQ/FSC, MLI-8 Note 4)', () => {
    expect(parseAwbLine('999-12345675-M', 'standard')).toEqual({ prefix: '999', serial: '12345675', consolidation: true });
    expect(parseAwbLine('999-12345675-M', 'query')).toEqual({ prefix: '999', serial: '12345675', partRef: 'M' });
    expect(parseAwbLine('999-12345678-ABC123456789', 'standard')).toMatchObject({ hawb: 'ABC123456789' });
    expect(parseAwbLine('999-12345675-ABC1-B', 'query')).toMatchObject({ hawb: 'ABC1', partRef: 'B' });
    expect(parseAwbLine('999-12345675-H1/TRACK99', 'standard')).toMatchObject({ hawb: 'H1', trackingId: 'TRACK99' });
    expect(formatAwbLine({ prefix: '999', serial: '12345675', hawb: 'ABC1', partRef: 'B' }, 'query')).toBe('999-12345675-ABC1-B');
    expect(awbKey({ prefix: '999', serial: '12345675', hawb: 'ABC1' })).toBe('999-12345675-ABC1');
  });
});

// ── (c) parser, every Appendix B example ──────────────────────────────────

describe('parser: every Appendix B example parses with nothing left over', () => {
  for (const [name, lines] of Object.entries(B.ALL_EXAMPLES)) {
    it(name, () => {
      const m = parseCamirMessage(lines);
      expect(m.smi).toBe(lines[0]);
      // An FDM names a flight, not an air waybill (MST-11).
      if (lines[0] === 'FDM') expect(m.departure).toBeDefined();
      else expect(m.awb).toBeDefined();
      expect(m.unknown).toEqual([]);
    });
  }
  it('FSC_SINGLE_BILL_RUN (five messages)', () => {
    for (const lines of splitMessages(B.FSC_SINGLE_BILL_RUN)) expect(parseCamirMessage(lines).unknown).toEqual([]);
  });
});

describe('parser: fields', () => {
  it('reads the master FRI with permit to proceed and a local transfer to a FIRMS code (B-3)', () => {
    const m = parseCamirMessage(B.FRI_MASTER_PTP);
    expect(m.ccl).toEqual({ airport: 'ANC', operator: 'XYZ' });
    expect(m.awb).toMatchObject({ consolidation: true });
    expect(m.waybill).toEqual({
      origin: 'NRT', permitToProceedAirport: 'JFK', pieces: 10, weightCode: 'K', weight: '100',
      description: ['WIDGETS'], permitToProceedDate: '28OCT',
    });
    expect(m.arrivals).toEqual([{ carrier: 'XYZ', flight: '123', date: '28OCT' }]);
    expect(m.consignee).toEqual({ name: 'WORLD OF WIDGETS', street: '12345 N. INDUSTRIAL LANE', city: 'NEW YORK', state: 'NY', country: 'US', postal: undefined, phone: '123-456-7890' });
    expect(m.transfers).toEqual([{ destination: 'JFK', type: 'D', premises: 'A123' }]);
  });

  it('reads the advance house FRI without CCL or ARR (B-4)', () => {
    const m = parseCamirMessage(B.FRI_HOUSE_ADVANCE);
    expect(m.ccl).toBeUndefined();
    expect(m.arrivals).toEqual([]);
    expect(m.awb).toEqual({ prefix: '999', serial: '12345678', hawb: 'ABC123456789' });
    expect(m.waybill?.weight).toBe('2.125');
    expect(m.shipper).toMatchObject({ name: 'SPEEDY MANUFACTURING LTD.', city: 'TAIPEI', country: 'TW' });
  });

  it('reads transfers with an onward carrier and in-bond number, and CSD value/currency (B-8)', () => {
    const m = parseCamirMessage(B.FRI_TRANSFER_ONWARD);
    expect(m.arrivals[0]).toEqual({ carrier: 'BA', flight: '0818', date: '27DEC' });
    expect(m.transfers).toEqual([{ destination: 'ORD', type: 'D', carrier: 'UAL', inbondNumber: '970000006' }]);
    expect(m.shipmentDescription).toEqual({ originCountry: undefined, value: '4500', currency: 'USD', hts: [] });
    expect(parseCamirMessage(B.FRC_TRN_CANCEL).transfers).toEqual([{ cancel: true }]);
  });

  it('reads RFA with and without explanation, and a split part on ARR (B-11, B-12)', () => {
    expect(parseCamirMessage(B.FRX_SIMPLE).amendment).toEqual({ code: '01', explanation: 'REMARKS' });
    const part = parseCamirMessage(B.FRX_PART);
    expect(part.amendment).toEqual({ code: '07', explanation: undefined });
    expect(part.arrivals[0]).toEqual({ carrier: 'TWA', flight: '001', date: '06NOV', partRef: 'B' });
  });

  it('reads CSN: action, pieces, date, time, entry type and number (B-13)', () => {
    expect(parseCamirMessage(B.FSN_GENERAL_EXAM).csn).toEqual({
      action: '1C', pieces: 20, date: '01APR', time: '1430', entryType: '01', entryNumber: '58232873876',
    });
  });

  it('tolerates CBP\'s doubled slash in "CSN//1A-20" (B-14)', () => {
    expect(parseCamirMessage(B.FSI_INTENSIVE_EXAM).csn).toMatchObject({ action: '1A', pieces: 20, entryType: '01' });
  });

  it('reads CSN remarks with no entry (HLD port, CSN Note 1)', () => {
    expect(parseCamirMessage(['FSN', 'JFKXYZ', '999-12345675-H1', 'ARR/XYZ123/25OCT', 'CSN/1H-10/25OCT0900//HLD4701']).csn)
      .toEqual({ action: '1H', pieces: 10, date: '25OCT', time: '0900', remarks: 'HLD4701' });
  });

  it('reads ASN from trade (B-13)', () => {
    expect(parseCamirMessage(B.FSN_ASN3).asn).toEqual({ code: '3', explanation: undefined });
  });

  it('reads FSC answers: incomplete, routing, split continuation lines (B-15)', () => {
    expect(parseCamirMessage(B.FSC_INCOMPLETE)).toMatchObject({ fsc: '04', text: ['MISSING SHP CNE'] });
    expect(parseCamirMessage(B.FSC_ROUTING)).toMatchObject({ fsc: '08', text: ['ARR-ANC PTP-ORD INB-ORDJFK-A'] });
    expect(parseCamirMessage(B.FSC_SPLIT).text).toEqual(['BILL IS SPLIT', 'A-PA016/23SEP', 'B-PA014/23SEP', 'C-PA016/24SEP']);
  });

  it('reads FSC/10: the air waybill on file goes in onFile, apart from the header arrival (B-17)', () => {
    const last = splitMessages(B.FSC_SINGLE_BILL_RUN)[4];
    const m = parseCamirMessage(last);
    expect(m.awb).toEqual({ prefix: '999', serial: '12345675', partRef: 'A' });
    expect(m.arrivals).toEqual([{ carrier: 'ZZ', flight: '0100', date: '24OCT' }]);
    expect(m.onFile?.waybill).toMatchObject({ origin: 'KHH', permitToProceedAirport: 'SFO', pieces: 50, description: ['SHOES', 'SOCKS'], permitToProceedDate: '24OCT' });
    expect(m.onFile?.arrivals).toEqual([{ carrier: 'ZZ', flight: '0100', date: '24OCT', partRef: 'A', boardedPieces: 10, boardedWeightCode: 'K', boardedWeight: '50.0' }]);
    expect(m.onFile?.transfers).toEqual([
      { destination: 'ORD', type: 'D', other: '97000006' },
      { destination: 'ORD', type: 'D', premises: 'J999' },
    ]);
  });

  it('reads a FER: ERF flight line, AWB and ERR codes', () => {
    const m = parseCamirMessage(['FER', '/16DEC', '999-12345675-ABC1', 'ERR/000COMPLETE TRANSACTION REJECTED', 'ERR/026INVALID FOREIGN AIRPORT OF ORIGIN CODE']);
    expect(m.erf).toEqual({ carrier: undefined, flight: undefined, date: '16DEC' });
    expect(m.awb).toMatchObject({ hawb: 'ABC1' });
    expect(m.errors).toEqual([
      { code: '000', text: 'COMPLETE TRANSACTION REJECTED' },
      { code: '026', text: 'INVALID FOREIGN AIRPORT OF ORIGIN CODE' },
    ]);
    expect(parseCamirMessage(['FER', 'XYZ123/25OCT', '999-12345675-ABC1', 'ERR/134 DESCRIPTION LINE TRUNCATED TO 35 CHARS']).erf)
      .toEqual({ carrier: 'XYZ', flight: '123', date: '25OCT' });
  });
});

// ── (b) builders ──────────────────────────────────────────────────────────

describe('FRI builder: golden against Appendix B', () => {
  it('rebuilds the advance house FRI byte for byte (B-4)', () => {
    const built = buildFri(houseAdvance());
    expect(built.lines).toEqual(B.FRI_HOUSE_ADVANCE);
    expect(built.awbKey).toBe('999-12345678-ABC123456789');
  });

  it('warns, but does not refuse, on CBP\'s non-mod-7 serial (Appendix A 024 note)', () => {
    const built = buildFri(houseAdvance());
    expect(built.warnings).toEqual([expect.objectContaining({ field: 'mawb.serial' })]);
    expect(buildFri({ ...houseAdvance(), mawb: { prefix: '999', serial: '12345675' } }).warnings).toEqual([]);
    expect(buildFri({ ...houseAdvance(), mawb: { prefix: 'KLM', serial: '12345678' } }).warnings).toEqual([]);
  });

  it('rebuilds the carrier house FRI with permit to proceed (B-4/B-5)', () => {
    const built = buildFri({
      mawb: { prefix: '999', serial: '12345673' },
      hawb: 'ABC123456789',
      ccl: { airport: 'ANC', carrier: 'BA' },
      arrival: { carrier: 'BA', flight: '812', date: '24MAY' },
      originAirport: 'NRT',
      permitToProceed: { airport: 'ORD', date: '24MAY' },
      pieces: 1, weightCode: 'K', weight: 5000, description: 'widgets',
      shipper: { name: 'Far East Co', street: '12 Virginia Court', city: 'Tokyo', country: 'JP' },
      consignee: { name: 'Air Midwest Inc', street: '8789 Midwest Drive', city: 'South Bend', state: 'IN', country: 'US', postal: '82245', phone: '312-555-1212' },
    });
    expect(built.lines).toEqual(B.FRI_HOUSE_CARRIER_PTP);
  });

  it('writes a consignee with a phone but no postal code with two separators (B-3 note)', () => {
    const built = buildFri({ ...houseAdvance(), consignee: { name: 'World of Widgets', street: '12345 N. Industrial Lane', city: 'New York', state: 'NY', country: 'US', phone: '123-456-7890' } });
    expect(built.lines.slice(-4)).toEqual(['CNE/WORLD OF WIDGETS', '/12345 N. INDUSTRIAL LANE', '/NEW YORK/NY', '/US//123-456-7890']);
  });

  it('writes a local transfer to a FIRMS code with two separators (B-3), and an in-bond with onward carrier (B-8)', () => {
    const local = buildFri({
      ...houseAdvance(),
      mawb: { prefix: '999', serial: '12345675' },
      ccl: { airport: 'ANC', carrier: 'XYZ' },
      arrival: { carrier: 'XYZ', flight: '123', date: '28OCT' },
      permitToProceed: { airport: 'JFK', date: '28OCT' },
      transfer: { destination: 'JFK', type: 'D', premises: 'A123' },
    });
    expect(local.lines).toContain('TRN/JFK-D//A123');
    const inbond = buildFri({
      ...houseAdvance(),
      ccl: { airport: 'JFK', carrier: 'BA' },
      arrival: { carrier: 'BA', flight: '0818', date: '27DEC' },
      transfer: { destination: 'ORD', type: 'D', onwardCarrier: 'UAL', inbondNumber: '970000006' },
      shipmentDescription: { value: 4500, currency: 'USD', hts: ['640299'] },
    });
    expect(inbond.lines.slice(-2)).toEqual(['TRN/ORD-D/UAL/970000006', 'CSD//4500-USD/640299']);
    expect(buildFri({ ...houseAdvance(), transfer: { cancel: true } }).lines).toContain('TRN/000');
  });

  it('continues a long description on lines that start with "/" (WBL, up to 13 continuation lines)', () => {
    const built = buildFri({ ...houseAdvance(), description: 'Mens cotton knitted t-shirts/polo shirts and ladies woven blouses' });
    expect(built.lines[2]).toBe('WBL/NRT/T10/K2.125/MENS COTTON KNITTED T-SHIRTS POLO');
    expect(built.lines[3]).toBe('/SHIRTS AND LADIES WOVEN BLOUSES');
    expect(built.lines.every((l) => !l.slice(4).includes('//') || l.startsWith('/US') || l.startsWith('TRN'))).toBe(true);
  });

  it('adds FDA and a tracking id when given', () => {
    const built = buildFri({ ...houseAdvance(), fda: true, trackingId: '1Z999' });
    expect(built.lines[1]).toBe('999-12345678-ABC123456789/1Z999');
    expect(built.lines.at(-1)).toBe('FDA');
  });

  it('pads a short flight number to 3 digits (NNN)', () => {
    const built = buildFri({ ...houseAdvance(), ccl: { airport: 'JFK', carrier: 'DL' }, arrival: { carrier: 'dl', flight: '1', date: '2026-02-15' } });
    expect(built.lines).toContain('ARR/DL001/15FEB');
  });
});

describe('FRI builder: refusals, each with the CBP error it prevents', () => {
  const codesOf = (input: HouseWaybillInput) => issuesOf(() => buildFri(input)).map((i) => `${i.field}:${i.cbpError ?? ''}`);

  it('AWB prefix, serial, house number', () => {
    expect(codesOf({ ...houseAdvance(), mawb: { prefix: '99', serial: '12345675' } })).toContain('mawb.prefix:023');
    expect(codesOf({ ...houseAdvance(), mawb: { prefix: '999', serial: '1234567' } })).toContain('mawb.serial:024');
    expect(codesOf({ ...houseAdvance(), hawb: 'ABCDEFGHIJKLM' })).toContain('hawb:025');
    expect(codesOf({ ...houseAdvance(), hawb: 'M' })).toContain('hawb:025');
    expect(codesOf({ ...houseAdvance(), hawb: '' })).toContain('hawb:025');
  });

  it('house number keeps its letters and drops separators (122.48a(d)(2)(i))', () => {
    expect(buildFri({ ...houseAdvance(), hawb: 'abc-1234' }).lines[1]).toBe('999-12345678-ABC1234');
  });

  it('122.48a(d)(2) data elements: origin, pieces, weight, description, shipper, consignee', () => {
    const codes = codesOf({
      ...houseAdvance(),
      originAirport: 'JFK',
      pieces: 0,
      weight: '0',
      description: '  ',
      shipper: undefined,
      consignee: undefined,
    });
    expect(codes).toEqual(expect.arrayContaining(['originAirport:026', 'pieces:131', 'weight:133', 'description:548', 'shipper:549', 'consignee:550']));
  });

  it('shipper must be at a foreign address (122.48a(d)(2)(vi))', () => {
    expect(codesOf({ ...houseAdvance(), shipper: { name: 'X', city: 'Miami', country: 'US' } })).toContain('shipper.country:549');
  });

  it('weight format: up to 3 decimals, at most 7 characters', () => {
    expect(codesOf({ ...houseAdvance(), weight: '12.3456' })).toContain('weight:133');
    expect(codesOf({ ...houseAdvance(), weight: '12345678' })).toContain('weight:133');
    expect(() => buildFri({ ...houseAdvance(), weight: '1234567' })).not.toThrow();
  });

  it('refuses rather than truncates party fields CBP would cut (151 to 167)', () => {
    expect(codesOf({ ...houseAdvance(), consignee: { ...houseAdvance().consignee!, city: 'South San Francisco' } })).toContain('consignee.city:163');
    expect(codesOf({ ...houseAdvance(), shipper: { ...houseAdvance().shipper!, name: 'A'.repeat(36) } })).toContain('shipper.name:151');
    expect(codesOf({ ...houseAdvance(), consignee: { ...houseAdvance().consignee!, country: 'USA' } })).toContain('consignee.country:165');
  });

  it('CCL and ARR go together; US airports and carrier codes are checked', () => {
    expect(codesOf({ ...houseAdvance(), ccl: { airport: 'JFK', carrier: 'DL' } })).toContain('arrival:008');
    expect(codesOf({ ...houseAdvance(), ccl: { airport: 'XXX', carrier: 'DL' }, arrival: { carrier: 'DL', flight: '1', date: '15FEB' } })).toContain('ccl.airport:020');
    expect(codesOf({ ...houseAdvance(), ccl: { airport: 'JFK', carrier: 'U2' }, arrival: { carrier: 'U2', flight: '1', date: '15FEB' } })).toContain('arrival.carrier:021');
    expect(codesOf({ ...houseAdvance(), ccl: { airport: 'JFK', carrier: 'DL' }, arrival: { carrier: 'DL', flight: '12345', date: '15FEB' } })).toContain('arrival.flight:030');
    expect(codesOf({ ...houseAdvance(), ccl: { airport: 'JFK', carrier: 'DL' }, arrival: { carrier: 'DL', flight: '12', date: '32FEB' } })).toContain('arrival.date:029');
  });

  it('a house in-bond needs a valid 9-digit in-bond number (TRN Note 6)', () => {
    const base = { ...houseAdvance(), ccl: { airport: 'JFK', carrier: 'BA' }, arrival: { carrier: 'BA', flight: '818', date: '27DEC' } };
    expect(codesOf({ ...base, transfer: { destination: 'ORD', type: 'D', onwardCarrier: 'UAL' } })).toContain('transfer.inbondNumber:174');
    expect(codesOf({ ...base, transfer: { destination: 'ORD', type: 'D', onwardCarrier: 'UAL', inbondNumber: '970000005' } })).toContain('transfer.inbondNumber:174');
    expect(codesOf({ ...base, transfer: { destination: 'XYZ', type: 'D', inbondNumber: '970000006' } })).toContain('transfer.destination:171');
  });

  it('CSD needs an HTS number when sent for a non-express bill (CSD Note 1)', () => {
    expect(codesOf({ ...houseAdvance(), shipmentDescription: { value: 100, currency: 'USD' } })).toContain('shipmentDescription.hts:104');
    expect(codesOf({ ...houseAdvance(), shipmentDescription: { value: 100, currency: 'US', hts: ['12345'] } }))
      .toEqual(expect.arrayContaining(['shipmentDescription.currency:186', 'shipmentDescription.hts.0:183']));
  });

  it('collects every problem before refusing', () => {
    expect(issuesOf(() => buildFri({ ...houseAdvance(), originAirport: '', pieces: -1, weightCode: 'X' as 'K' })).length).toBeGreaterThanOrEqual(3);
  });
});

describe('FRC, FRX and FSQ builders', () => {
  it('rebuilds the house FRC amending origin (B-7) byte for byte', () => {
    const built = buildFrc({
      mawb: { prefix: '999', serial: '12345673' },
      hawb: '01924361',
      ccl: { airport: 'JFK', carrier: 'DL' },
      arrival: { carrier: 'DL', flight: '001', date: '15FEB' },
      originAirport: 'ORY',
      pieces: 4, weightCode: 'K', weight: '105', description: 'SHOES',
    }, { code: '18' });
    expect(built.lines).toEqual(B.FRC_HOUSE_ORIGIN);
  });

  it('FRC requires a valid reason for amendment (RFA, Appendix A)', () => {
    expect(issuesOf(() => buildFrc(houseAdvance(), { code: '22' })).map((i) => i.cbpError)).toContain('013');
    expect(issuesOf(() => buildFrc(houseAdvance(), { code: '03', explanation: 'A'.repeat(21) })).map((i) => i.cbpError)).toContain('005');
    expect(buildFrc(houseAdvance(), { code: '3', explanation: 'wrong consignee' }).lines.at(-1)).toBe('RFA/03/WRONG CONSIGNEE');
  });

  it('FRX for a house: AWB and RFA, CCL/ARR only when the carrier reported them (FRX Note 2)', () => {
    expect(buildFrx({ mawb: { prefix: '999', serial: '12345678' }, hawb: 'ABC1', amendment: { code: '03' } }).lines)
      .toEqual(['FRX', '999-12345678-ABC1', 'RFA/03']);
    expect(buildFrx({
      mawb: { prefix: '999', serial: '12345678' }, hawb: 'ABC1',
      ccl: { airport: 'LHR'.replace('LHR', 'JFK'), carrier: 'PAA' }, arrival: { carrier: 'PAA', flight: '708', date: '13NOV' },
      amendment: { code: '01', explanation: 'REMARKS' },
    }).lines).toEqual(['FRX', 'JFKPAA', '999-12345678-ABC1', 'ARR/PAA708/13NOV', 'RFA/01/REMARKS']);
  });

  it('rebuilds Appendix B FSQ examples (B-15)', () => {
    expect(buildFsq({ mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'JFK', carrier: 'PA' }, code: '02' }).lines).toEqual(B.FSQ_STATUS);
    expect(buildFsq({ mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'JFK', carrier: 'PA' }, code: '01' }).lines).toEqual(B.FSQ_ROUTING);
    expect(buildFsq({ mawb: { prefix: '999', serial: '12345675' }, ccl: { airport: 'LAX', carrier: 'ZZ' }, partRef: 'A', code: '05' }).lines).toEqual(B.FSQ_SINGLE_BILL);
  });

  it('house FSQ goes without CCL (FSQ Note 1); a 1-letter house number is refused as ambiguous', () => {
    expect(buildFsq({ mawb: { prefix: '999', serial: '12345675' }, hawb: 'abc1', code: '05' }).lines).toEqual(['FSQ', '999-12345675-ABC1', 'FSQ/05']);
    expect(issuesOf(() => buildFsq({ mawb: { prefix: '999', serial: '12345675' }, hawb: 'A', code: '02' })).map((i) => i.field)).toContain('hawb');
    expect(issuesOf(() => buildFsq({ mawb: { prefix: '999', serial: '12345675' }, hawb: 'A1', code: '07' })).map((i) => i.cbpError)).toContain('075');
  });

  it('every built message survives the envelope and parses back to the same lines', () => {
    for (const built of [buildFri(houseAdvance()), buildFrc(houseAdvance(), { code: '19' }), buildFsq({ mawb: { prefix: '999', serial: '12345678' }, hawb: 'ABC123456789', code: '02' })]) {
      const wire = wrapTypeB({ cbpAddress: cbpAirAddress('CERT'), originator: 'TESTORG', lines: built.lines });
      const back = unwrapTypeB(wire).lines;
      expect(back).toEqual(built.lines);
      expect(parseCamirMessage(back).unknown).toEqual([]);
    }
  });
});

// ── (c) status mapping ────────────────────────────────────────────────────

describe('status mapping', () => {
  const sent = (action: 'FRI' | 'FRC' | 'FRX'): HouseState =>
    stateOnSent({ status: 'DRAFT', aceRecord: action !== 'FRI', lastAction: null }, action);

  it('FER with first error 000 rejects an FRI: nothing on file, FRI allowed again', () => {
    const effect = classifyAirMessage(parseCamirMessage(['FER', '/16DEC', '999-12345675-ABC1', 'ERR/000COMPLETE TRANSACTION REJECTED', 'ERR/026INVALID FOREIGN AIRPORT OF ORIGIN CODE']));
    expect(effect).toEqual({ kind: 'rejected', errors: [{ code: '026', text: 'INVALID FOREIGN AIRPORT OF ORIGIN CODE' }] });
    const next = applyAirEffect(sent('FRI'), effect);
    expect(next).toEqual({ status: 'REJECTED', aceRecord: false, lastAction: 'FRI' });
    expect(allowedHouseActions(next)).toEqual(['FRI', 'FSQ']);
  });

  it('FER 000 with 040 means ACE already has the bill: amend by FRC', () => {
    const effect = classifyAirMessage(parseCamirMessage(['FER', '/16DEC', '999-12345675-ABC1', 'ERR/000COMPLETE TRANSACTION REJECTED', 'ERR/040BILL DATA ON FILE MUST BE AMENDED BY FRC']));
    expect(allowedHouseActions(applyAirEffect(sent('FRI'), effect))).toEqual(['FRC', 'FRX', 'FSQ']);
  });

  it('a rejected FRC leaves the record in ACE', () => {
    const effect = classifyAirMessage(parseCamirMessage(['FER', '/16DEC', '999-12345675-ABC1', 'ERR/000COMPLETE TRANSACTION REJECTED', 'ERR/013REQUIRED REASON FOR AMENDMENT MISSING']));
    expect(applyAirEffect(sent('FRC'), effect)).toMatchObject({ status: 'REJECTED', aceRecord: true });
  });

  it('a FER without 000 is a warning on an accepted message', () => {
    const effect = classifyAirMessage(parseCamirMessage(['FER', '/16DEC', '999-12345675-ABC1', 'ERR/134DESCRIPTION LINE TRUNCATED TO 35 CHARS']));
    expect(effect.kind).toBe('warnings');
    expect(applyAirEffect(sent('FRI'), effect)).toEqual({ status: 'WARNINGS', aceRecord: true, lastAction: 'FRI' });
  });

  it('FER 999 is a rejected query; the bill does not change', () => {
    const effect = classifyAirMessage(parseCamirMessage(['FER', '/16DEC', '999-12345675-ABC1', 'ERR/999FSQ MESSAGE REJECTED', 'ERR/075INVALID FSQ STATUS REQUEST']));
    expect(effect.kind).toBe('query_rejected');
    expect(applyAirEffect(sent('FRI'), effect)).toEqual(sent('FRI'));
  });

  it('FSN and FSI dispositions put the bill on file and carry CBP\'s meaning (B-13, B-14)', () => {
    const fsn = classifyAirMessage(parseCamirMessage(B.FSN_INTENSIVE_EXAM));
    expect(fsn).toMatchObject({ kind: 'disposition', source: 'FSN', dispositionKind: 'exam', text: 'Entry processed: CBP intensive examination required' });
    expect(applyAirEffect(sent('FRI'), fsn).status).toBe('ON_FILE');
    expect(classifyAirMessage(parseCamirMessage(B.FSI_EXAM_DONE))).toMatchObject({ source: 'FSI', dispositionKind: 'exam_done' });
  });

  it('FSC answers: 10 on file, 01 deleted, 00 after FRX cancelled, 03 changes nothing', () => {
    const fsc = (code: string) => classifyAirMessage(parseCamirMessage(['FSC', '999-12345675-ABC1', `FSC/${code}`]));
    expect(applyAirEffect(sent('FRI'), fsc('10')).status).toBe('ON_FILE');
    expect(applyAirEffect(sent('FRX'), fsc('01'))).toMatchObject({ status: 'CANCELLED', aceRecord: false });
    expect(applyAirEffect(sent('FRX'), fsc('00'))).toMatchObject({ status: 'CANCELLED', aceRecord: false });
    expect(applyAirEffect(sent('FRI'), fsc('00'))).toMatchObject({ status: 'SENT', aceRecord: false });
    expect(applyAirEffect(sent('FRI'), fsc('03'))).toEqual(sent('FRI'));
    expect(fsc('04')).toMatchObject({ kind: 'condition', description: 'Bill incomplete; notifications not sent' });
  });

  it('a cancel in flight is not undone by a late disposition', () => {
    const fsn = classifyAirMessage(parseCamirMessage(B.FSN_GENERAL_EXAM));
    expect(applyAirEffect(sent('FRX'), fsn).status).toBe('CANCEL_SENT');
  });

  it('allowed actions by state', () => {
    expect(allowedHouseActions({ status: 'DRAFT', aceRecord: false, lastAction: null })).toEqual(['FRI']);
    expect(allowedHouseActions({ status: 'ON_FILE', aceRecord: true, lastAction: 'FRI' })).toEqual(['FRC', 'FRX', 'FSQ']);
    expect(allowedHouseActions({ status: 'CANCEL_SENT', aceRecord: true, lastAction: 'FRX' })).toEqual(['FSQ']);
    expect(allowedHouseActions({ status: 'CANCELLED', aceRecord: false, lastAction: 'FRX' })).toEqual(['FSQ']);
    expect(allowedHouseActions({ status: 'SENDING', aceRecord: false, lastAction: null })).toEqual([]);
  });
});

describe('reference data', () => {
  it('knows CBP airports from Appendix A, including the 2020 changes', () => {
    for (const code of ['JFK', 'LAX', 'ORD', 'MIA', 'ANC', 'SFO', 'SWF', 'PBG']) expect(isCbpDomesticAirport(code)).toBe(true);
    for (const code of ['NRT', 'FRA', 'HKG', 'XXX']) expect(isCbpDomesticAirport(code)).toBe(false);
  });
});
