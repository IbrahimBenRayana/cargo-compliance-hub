/**
 * Every Air manifest import message beyond the house set: simple and master
 * FRI/FRC/FRX from the incoming carrier, express FXI/FXC/FXX, FDM, FSN from
 * trade and FSQ/06. Golden against CBP's Appendix B v1.3 wherever CBP gives an
 * example; the two examples that break CBP's own field rules (LHR as a U.S.
 * cargo control airport, an 11-digit HTS) are rebuilt with that one field
 * corrected, and the builder's refusal of the published value is asserted.
 */
import { describe, it, expect } from 'vitest';
import {
  AirAmsValidationError,
  buildFdm,
  buildFsq,
  buildTradeFsn,
  buildWaybillCancel,
  buildWaybillReport,
  departureKey,
  parseCamirMessage,
  type AirParty,
  type AirWaybillInput,
} from '../airAms/index.js';
import * as B from './fixtures/camirAirAppendixB.js';

const issuesOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof AirAmsValidationError) return err.issues;
    throw err;
  }
  return [];
};
const codesOf = (fn: () => unknown) => issuesOf(fn).map((i) => `${i.field}:${i.cbpError ?? ''}`);

const totler: AirParty = { name: 'Totler Toys', street: '12 Virginia Court', city: 'Frankfurt', country: 'DE' };
const toysRWe: AirParty = { name: 'Toys R We', street: '8812 Fun Street', city: 'New York', state: 'NY', country: 'US', postal: '12345', phone: '123-456-7890' };
const morrison: AirParty = { name: 'Morrison Express Corp. Ltd.', street: '12 Virginia Court', city: 'Taipei', country: 'TW' };
const totalLine: AirParty = { name: 'Total Line Intl', street: '2779 High Street', city: 'Los Angeles', country: 'US', postal: '90045', phone: '2135551212' };
const tokyoToys: AirParty = { name: 'Totler Toys', street: '123 Main Street', city: 'Tokyo', country: 'JP' };

const simple = (over: Partial<AirWaybillInput> = {}): AirWaybillInput => ({
  level: 'simple',
  mawb: { prefix: '999', serial: '12345675' },
  ccl: { airport: 'JFK', carrier: 'XYZ' },
  arrival: { carrier: 'XYZ', flight: '123', date: '25OCT' },
  originAirport: 'FRA',
  pieces: 1,
  weightCode: 'K',
  weight: 10,
  description: 'Toys',
  shipper: totler,
  consignee: toysRWe,
  ...over,
});

describe('simple and master FRI from the incoming carrier: golden against Appendix B', () => {
  it('B-3 simple air waybill', () => {
    const built = buildWaybillReport('FRI', simple());
    expect(built.lines).toEqual(B.FRI_SIMPLE);
    expect(built.awbKey).toBe('999-12345675');
    expect(built.warnings).toEqual([]);
  });

  it('B-3 master with permit to proceed and a local transfer to a deconsolidator FIRMS code', () => {
    const built = buildWaybillReport('FRI', simple({
      level: 'master',
      ccl: { airport: 'ANC', carrier: 'XYZ' },
      arrival: { carrier: 'XYZ', flight: '123', date: '28OCT' },
      originAirport: 'NRT',
      permitToProceed: { airport: 'JFK', date: '28OCT' },
      pieces: 10,
      weight: 100,
      description: 'Widgets',
      shipper: { name: 'Willhelms Widgets', street: '12 Virginia Court', city: 'Tokyo', country: 'JP' },
      consignee: { name: 'World of Widgets', street: '12345 N. Industrial Lane', city: 'New York', state: 'NY', country: 'US', phone: '123-456-7890' },
      transfer: { destination: 'JFK', type: 'D', premises: 'A123' },
    }));
    expect(built.lines).toEqual(B.FRI_MASTER_PTP);
    expect(built.awbKey).toBe('999-12345675');
  });

  it('B-4 master, direct arrival (warns on CBP\'s non-mod-7 serial)', () => {
    const built = buildWaybillReport('FRI', simple({
      level: 'master',
      mawb: { prefix: '999', serial: '12345678' },
      arrival: { carrier: 'XYZ', flight: '818', date: '27MAY' },
      originAirport: 'NRT',
      pieces: 1079,
      weight: 12744,
      description: 'Consolidation',
      shipper: morrison,
      consignee: totalLine,
    }));
    expect(built.lines).toEqual(B.FRI_MASTER);
    expect(built.warnings.map((w) => w.field)).toEqual(['mawb.serial']);
  });

  it('B-8 simple bill in-bond to JFK under a 9-digit in-bond number, CSD without HTS (warned, as CBP prints it)', () => {
    const built = buildWaybillReport('FRI', simple({
      ccl: { airport: 'ANC', carrier: 'XYZ' },
      transfer: { destination: 'JFK', type: 'D', inbondNumber: '970000006' },
      shipmentDescription: { value: 123000, currency: 'USD' },
    }));
    expect(built.lines).toEqual(B.FRI_TRANSFER_INBOND);
    expect(built.warnings.map((w) => w.cbpError)).toEqual(['104']);
  });

  it('B-8 consolidation in-bond to ORD aboard an onward carrier', () => {
    const built = buildWaybillReport('FRI', simple({
      level: 'master',
      ccl: { airport: 'JFK', carrier: 'BA' },
      arrival: { carrier: 'BA', flight: '0818', date: '27DEC' },
      pieces: 1079,
      weight: 12744,
      description: 'Consol',
      shipper: { ...morrison, city: 'Frankfurt', country: 'DE' },
      consignee: totalLine,
      transfer: { destination: 'ORD', type: 'D', onwardCarrier: 'UAL', inbondNumber: '970000006' },
      shipmentDescription: { value: 4500, currency: 'USD' },
    }));
    expect(built.lines).toEqual(B.FRI_TRANSFER_ONWARD);
  });

  it('a master with an IATA prefix may go in-bond on its own AWB number; a house or a non-IATA prefix may not (TRN Note 6)', () => {
    const inbond = { transfer: { destination: 'ORD', type: 'D' as const, onwardCarrier: 'UAL' } };
    expect(buildWaybillReport('FRI', simple({ level: 'master', ...inbond })).lines).toContain('TRN/ORD-D/UAL');
    expect(codesOf(() => buildWaybillReport('FRI', simple({ level: 'master', mawb: { prefix: 'XYZ', serial: '12345675' }, ...inbond })))).toContain('transfer.inbondNumber:174');
  });
});

describe('simple FRC and FRX: golden against Appendix B', () => {
  it('B-7 amend the consignee of a simple shipment (no shipper needed on an amendment)', () => {
    const built = buildWaybillReport('FRC', simple({
      mawb: { prefix: '999', serial: '12345678' },
      ccl: { airport: 'ORD', carrier: 'KLM' },
      arrival: { carrier: 'KLM', flight: '123', date: '17JUN' },
      originAirport: 'AMS',
      weightCode: 'L',
      weight: 50,
      description: 'Seat belt retractor',
      shipper: undefined,
      consignee: { name: 'Nippon Car Dealer', street: '345 N. Industrial Lane', city: 'Chicago', state: 'IL', country: 'US', phone: '123-456-7890' },
    }), { code: '03' });
    expect(built.lines).toEqual(B.FRC_CONSIGNEE);
  });

  it('B-7 delete all transfer detail with TRN/000', () => {
    const built = buildWaybillReport('FRC', simple({
      mawb: { prefix: '999', serial: '87654321' },
      ccl: { airport: 'JFK', carrier: 'DL' },
      arrival: { carrier: 'DL', flight: '2', date: '12JUL' },
      pieces: 5,
      description: 'Glass insulator',
      shipper: undefined,
      consignee: undefined,
      transfer: { cancel: true },
    }), { code: '03' });
    expect(built.lines).toEqual(B.FRC_TRN_CANCEL);
  });

  it('B-7 amend the waybill data of a simple shipment', () => {
    const built = buildWaybillReport('FRC', simple({
      mawb: { prefix: '999', serial: '12345678' },
      ccl: { airport: 'JFK', carrier: 'TWA' },
      arrival: { carrier: 'TWA', flight: '101', date: '27MAY' },
      originAirport: 'CKS',
      pieces: 1079,
      weight: 12744,
      description: 'Widgets',
      shipper: undefined,
      consignee: undefined,
    }), { code: '06' });
    expect(built.lines).toEqual(B.FRC_WAYBILL);
  });

  it('B-11 delete a simple shipment: CBP\'s LHR is refused as a U.S. airport; the rest rebuilds exactly', () => {
    const input = {
      level: 'simple' as const,
      mawb: { prefix: '999', serial: '12345678' },
      ccl: { airport: 'LHR', carrier: 'PAA' },
      arrival: { carrier: 'PAA', flight: '708', date: '13NOV' },
      amendment: { code: '01', explanation: 'Remarks' },
    };
    expect(codesOf(() => buildWaybillCancel('FRX', input))).toEqual(['ccl.airport:020']);
    const built = buildWaybillCancel('FRX', { ...input, ccl: { airport: 'JFK', carrier: 'PAA' } });
    expect(built.lines).toEqual(B.FRX_SIMPLE.map((l) => (l === 'LHRPAA' ? 'JFKPAA' : l)));
  });

  it('B-12 delete part B of a split master', () => {
    const built = buildWaybillCancel('FRX', {
      level: 'master',
      mawb: { prefix: '999', serial: '12345678' },
      ccl: { airport: 'JFK', carrier: 'TWA' },
      arrival: { carrier: 'TWA', flight: '1', date: '06NOV', partRef: 'B' },
      amendment: { code: '07' },
    });
    expect(built.lines).toEqual(B.FRX_PART);
    expect(built.awbKey).toBe('999-12345678');
  });
});

describe('carrier rules: CCL/ARR, AGT, split shipments', () => {
  it('a simple or master bill needs CCL and ARR (the carrier files it), on reports and cancels', () => {
    expect(codesOf(() => buildWaybillReport('FRI', simple({ ccl: undefined, arrival: undefined })))).toContain('ccl:008');
    expect(codesOf(() => buildWaybillCancel('FRX', { level: 'master', mawb: { prefix: '999', serial: '12345675' }, amendment: { code: '01' } }))).toContain('ccl:008');
  });

  it('a simple or master bill has no house number', () => {
    expect(codesOf(() => buildWaybillReport('FRI', simple({ hawb: 'ABC123' })))).toContain('hawb:025');
  });

  it('writes the nominated agent after ARR: carrier code, FIRMS code or a 7-character ACE Air id (MLI-15)', () => {
    for (const agent of ['DL', 'UAL', 'A123', 'BCBPS7P']) {
      const lines = buildWaybillReport('FRI', simple({ level: 'master', agent })).lines;
      expect(lines[lines.indexOf('ARR/XYZ123/25OCT') + 1]).toBe(`AGT/${agent}`);
    }
    expect(buildWaybillReport('FRC', simple({ agent: 'A123' }), { code: '03' }).lines).toContain('AGT/A123');
    expect(codesOf(() => buildWaybillReport('FRI', simple({ agent: 'TOOLONG12' })))).toContain('agent:141');
    expect(codesOf(() => buildWaybillReport('FRI', simple({ level: 'house', hawb: 'H1', agent: 'DL' })))).toContain('agent:102');
  });

  it('a split part arrival carries the boarded pieces and weight (MLI-11 Note 2), fewer than the bill total', () => {
    const split = simple({ level: 'master', pieces: 10, arrival: { carrier: 'XYZ', flight: '123', date: '14FEB', partRef: 'A', boarded: { pieces: 1, weightCode: 'K', weight: 1 } } });
    expect(buildWaybillReport('FRI', split).lines).toContain('ARR/XYZ123/14FEB-A/B1/K1');
    expect(codesOf(() => buildWaybillReport('FRI', simple({ level: 'master', arrival: { carrier: 'XYZ', flight: '123', date: '14FEB', partRef: 'A' } })))).toContain('arrival.boarded:121');
    expect(codesOf(() => buildWaybillReport('FRI', simple({
      pieces: 1, arrival: { carrier: 'XYZ', flight: '123', date: '14FEB', partRef: 'A', boarded: { pieces: 1, weightCode: 'K', weight: 1 } },
    })))).toContain('arrival.boarded.pieces:117');
    expect(codesOf(() => buildWaybillReport('FRI', simple({ arrival: { carrier: 'XYZ', flight: '123', date: '14FEB', boarded: { pieces: 1, weightCode: 'K', weight: 1 } } })))).toContain('arrival.boarded:129');
  });
});

describe('express FXI, FXC, FXX: golden against Appendix B', () => {
  const expressHouse = (over: Partial<AirWaybillInput> = {}): AirWaybillInput => ({
    level: 'house',
    mawb: { prefix: '999', serial: '12345678' },
    hawb: '23456789',
    ccl: { airport: 'ANC', carrier: 'FDX' },
    arrival: { carrier: 'FDX', flight: '0078', date: '25OCT' },
    originAirport: 'TYO',
    pieces: 1,
    weightCode: 'K',
    weight: 10,
    description: 'Toys',
    shipper: tokyoToys,
    consignee: toysRWe,
    ...over,
  });

  it('B-9 express house with CED and CSD (warns on CBP\'s JPY value: CSD Note 3 asks for USD)', () => {
    const built = buildWaybillReport('FXI', expressHouse({
      ced: { entryType: '11', entryNumber: '90012345678' },
      shipmentDescription: { originCountry: 'JP', value: 1000, currency: 'JPY', hts: ['4001210020'] },
    }));
    expect(built.lines).toEqual(B.FXI_INFORMAL);
    expect(built.awbKey).toBe('999-12345678-23456789');
    expect(built.warnings.map((w) => `${w.field}:${w.cbpError}`)).toEqual(['mawb.serial:undefined', 'shipmentDescription.currency:186']);
  });

  it('B-9 express house without CED or CSD builds, warning that CBP answers FER 188', () => {
    const built = buildWaybillReport('FXI', expressHouse({
      hawb: '12345678',
      arrival: { carrier: 'FDX', flight: '818', date: '27MAY' },
      pieces: 1079,
      weight: 12744,
      description: 'Sock shipment',
      consignee: { ...totalLine, name: 'Toys R We', street: '8812 Fun Street', city: 'New York', state: 'NY' },
    }));
    expect(built.lines).toEqual(B.FXI_NO_CED);
    expect(built.warnings.map((w) => w.cbpError)).toContain('188');
  });

  it('B-10 express amendment: CBP\'s 11-digit HTS is refused (CSD Note 2: 8 or 10); with 10 digits the rest rebuilds exactly', () => {
    const input = (hts: string) => expressHouse({
      mawb: { prefix: '023', serial: '12345678' },
      ced: { entryType: '11', entryNumber: '90012345678' },
      shipmentDescription: { originCountry: 'JP', value: 850, currency: 'USD', hts: [hts] },
    });
    expect(codesOf(() => buildWaybillReport('FXC', input('98765432109'), { code: '03' }))).toEqual(['shipmentDescription.hts.0:183']);
    const built = buildWaybillReport('FXC', input('9876543210'), { code: '03' });
    expect(built.lines).toEqual(B.FXC_INFORMAL.map((l) => (l === 'CSD/JP/850-USD/98765432109' ? 'CSD/JP/850-USD/9876543210' : l)));
  });

  it('B-10 amend the waybill line, and B-11 cancel the CED with CED/000', () => {
    const waybill = expressHouse({
      arrival: { carrier: 'FDX', flight: '0078', date: '12DEC' },
      pieces: 100,
      weight: 1000,
      description: 'Condenser',
      shipper: undefined,
      consignee: undefined,
    });
    expect(buildWaybillReport('FXC', waybill, { code: '21' }).lines).toEqual(B.FXC_WAYBILL);
    expect(buildWaybillReport('FXC', { ...waybill, ced: { cancel: true } }, { code: '21' }).lines).toEqual(B.FXC_CED_CANCEL);
  });

  it('B-11 and B-12 delete an express house, with and without explanation', () => {
    expect(buildWaybillCancel('FXX', {
      level: 'house', mawb: { prefix: '999', serial: '12345678' }, hawb: '123456789',
      ccl: { airport: 'ORD', carrier: 'KLM' }, arrival: { carrier: 'KLM', flight: '123', date: '17JUN' }, amendment: { code: '03' },
    }).lines).toEqual(B.FXX_HOUSE);
    expect(buildWaybillCancel('FXX', {
      level: 'house', mawb: { prefix: '999', serial: '12345673' }, hawb: '01924361',
      ccl: { airport: 'JFK', carrier: 'A123' }, arrival: { carrier: 'DL', flight: '001', date: '15FEB' }, amendment: { code: '03', explanation: 'Remarks' },
    }).lines).toEqual(B.FXX_HOUSE_REMARKS);
  });

  it('CED: express house only, entry types 11/86/87/91-94, number required for 11, 86 and 92 (MLI-14)', () => {
    expect(codesOf(() => buildWaybillReport('FRI', { ...expressHouse(), ced: { entryType: '11', entryNumber: '90012345678' } }))).toContain('ced:094');
    expect(codesOf(() => buildWaybillReport('FXI', expressHouse({ level: 'master', hawb: undefined, ced: { entryType: '11', entryNumber: '90012345678' } })))).toContain('ced:094');
    expect(codesOf(() => buildWaybillReport('FXI', expressHouse({ ced: { entryType: '01' } })))).toContain('ced.entryType:094');
    expect(codesOf(() => buildWaybillReport('FXI', expressHouse({ ced: { entryType: '86' } })))).toContain('ced.entryNumber:090');
    expect(codesOf(() => buildWaybillReport('FXI', expressHouse({ ced: { cancel: true } })))).toContain('ced:093');
    expect(buildWaybillReport('FXI', expressHouse({ ced: { entryType: '91' } })).lines).toContain('CED/91');
  });

  it('express HTS: required for entry types 11 and 92, 8 or 10 digits (CSD Notes 1 and 2)', () => {
    const noHts = { originCountry: 'JP', value: 850, currency: 'USD' };
    expect(codesOf(() => buildWaybillReport('FXI', expressHouse({ ced: { entryType: '11', entryNumber: '90012345678' }, shipmentDescription: noHts })))).toContain('shipmentDescription.hts:104');
    expect(() => buildWaybillReport('FXI', expressHouse({ ced: { entryType: '91' }, shipmentDescription: noHts }))).not.toThrow();
    expect(codesOf(() => buildWaybillReport('FXI', expressHouse({ shipmentDescription: { ...noHts, hts: ['400121'] } })))).toContain('shipmentDescription.hts.0:183');
  });
});

describe('FDM flight departure (MST-11, MLI-23)', () => {
  const now = new Date('2026-12-24T15:00:00Z');

  it('B-12 rebuilds the wheels-up message byte for byte', () => {
    const built = buildFdm({ carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoff: new Date('2026-12-24T14:30:00Z') }, now);
    expect(built.lines).toEqual(B.FDM_DEPARTURE);
    expect(built.awbKey).toBe(departureKey('KLM', '325', '25DEC'));
    expect(built.awbKey).toBe('FDM-KLM325-25DEC');
  });

  it('adds the actual carrier and flight of a code share (DEP Note 2)', () => {
    const built = buildFdm({ carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoff: '2026-12-24T14:30:00Z', actual: { carrier: 'DL', flight: '0161' } }, now);
    expect(built.lines[1]).toBe('DEP/KLM325/25DEC/24DEC1430/DL0161');
  });

  it('refuses a liftoff in the future, a bad flight and a missing carrier (DEP Note 1; no default carrier)', () => {
    expect(codesOf(() => buildFdm({ carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoff: '2026-12-24T15:30:00Z' }, now))).toEqual(['liftoff:051']);
    expect(codesOf(() => buildFdm({ carrier: 'KLM', flight: '32', scheduledArrival: '25DEC', liftoff: '2026-12-24T14:30:00Z' }, now))).toEqual(['flight:007']);
    expect(codesOf(() => buildFdm({ carrier: '', flight: '325', scheduledArrival: '25DEC', liftoff: '2026-12-24T14:30:00Z' }, now))).toEqual(['carrier:021']);
  });
});

describe('FSN from trade: ASN 3, 4, 7 (MST-9, MLI-25)', () => {
  const asn = (code: string, explanation?: string) => buildTradeFsn({
    level: 'simple',
    mawb: { prefix: '999', serial: '23234376' },
    ccl: { airport: 'MIA', carrier: 'KLM' },
    arrival: { carrier: 'KLM', flight: '325', date: '01APR' },
    code,
    explanation,
  });

  it('B-13 in-bond arrival (ASN3) rebuilds byte for byte', () => {
    const built = asn('3');
    expect(built.lines).toEqual(B.FSN_ASN3);
    expect(built.awbKey).toBe('999-23234376');
  });

  it('local transfer arrived (4) and in-bond exported (7), with an optional explanation; nothing else', () => {
    expect(asn('4').lines.at(-1)).toBe('ASN4');
    expect(asn('7', 'exported').lines.at(-1)).toBe('ASN7EXPORTED');
    expect(codesOf(() => asn('1'))).toEqual(['code:081']);
    expect(codesOf(() => asn('3', 'x'.repeat(21)))).toEqual(['explanation:006']);
  });

  it('a house under a master is reported by its house number, and parses back', () => {
    const built = buildTradeFsn({
      level: 'house', mawb: { prefix: '999', serial: '12345675' }, hawb: 'ABC123',
      ccl: { airport: 'JFK', carrier: 'XYZ' }, arrival: { carrier: 'XYZ', flight: '123', date: '25OCT' }, code: '4',
    });
    expect(built.lines).toEqual(['FSN', 'JFKXYZ', '999-12345675-ABC123', 'ARR/XYZ123/25OCT', 'ASN4']);
    expect(parseCamirMessage(built.lines).asn).toEqual({ code: '4', explanation: undefined });
  });
});

describe('FSQ/06: houses under a master', () => {
  it('names the master alone, keyed on the master', () => {
    const built = buildFsq({ mawb: { prefix: '999', serial: '12345675' }, code: '06' });
    expect(built.lines).toEqual(['FSQ', '999-12345675', 'FSQ/06']);
    expect(built.awbKey).toBe('999-12345675');
    expect(codesOf(() => buildFsq({ mawb: { prefix: '999', serial: '12345675' }, hawb: 'ABC', code: '06' }))).toEqual(['code:075']);
  });
});

describe('parser reads the new messages', () => {
  it('DEP line of an FDM', () => {
    expect(parseCamirMessage(B.FDM_DEPARTURE).departure).toEqual({
      carrier: 'KLM', flight: '325', scheduledArrival: '25DEC', liftoffDate: '24DEC', liftoffTime: '1430', actualCarrier: undefined, actualFlight: undefined,
    });
  });

  it('CED and the express AWB of an FXI', () => {
    const msg = parseCamirMessage(B.FXI_INFORMAL);
    expect(msg.ced).toBe('11/90012345678');
    expect(msg.awb).toMatchObject({ prefix: '999', serial: '12345678', hawb: '23456789' });
  });

  it('a master AWB line carries the consolidation flag, not a house number', () => {
    expect(parseCamirMessage(B.FRI_MASTER).awb).toEqual({ prefix: '999', serial: '12345678', consolidation: true });
  });
});
