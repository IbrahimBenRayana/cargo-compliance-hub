/**
 * Truck in-bond cert scenarios (099-105): CBP's second in-bond list.
 * Seven QP-Long adds to truck bills we create, then a delete of in-bond 1
 * from bill 1. All values here are fakes (ZZZ carriers, 999 bases).
 */
import { describe, it, expect } from 'vitest';
import { SCENARIO_INDEX, DRY_RUN_PARAMS, type CertParams } from '../scenarios/index.js';
import { certInbondNumber } from '../scenarios/inbond.js';
import { certTruckInbondNumber, certTruckBill } from '../scenarios/inbondTruck.js';
import { buildBatch, parseBatch, scenarioTag } from '../envelope/batch.js';
import { writeRecord, RecordCodecError } from '../records/codec.js';
import { computeInbondCheckDigit } from '../inbond/checkDigit.js';
import { QP10, QP30, QT95 } from '../inbond/recordDefs.js';

const params: CertParams = { ...DRY_RUN_PARAMS };
const TRUCK_IDS = ['099', '100', '101', '102', '103', '104', '105'];

async function generate(id: string, history: string[] = [], p: CertParams = params) {
  const wire = (await SCENARIO_INDEX.get(id)!.run(p, { priorResponseText: history[history.length - 1], allResponseTexts: history })) as string[];
  for (const line of wire) expect(line).toHaveLength(80);
  const batch = parseBatch(wire);
  return { appId: batch.appId?.trim(), lines: batch.blocks[0].transactionLines, userData: batch.blocks[0].header.values.userData?.trim() };
}

const record = (lines: string[], id: string) => lines.filter((l) => l.startsWith(id));

/** A QT accepting an add (QP10 A + QP30 A) or a delete from the bill (QP10 B + QP30 D). */
function qt(id: string, kind: 'add' | 'delete', accepted = true): string {
  const inBondNumber = certTruckInbondNumber(params, id);
  const bill = certTruckBill(params, id);
  const lines = kind === 'add'
    ? [
        writeRecord(QP10, { actionCode: 'A', inBondEntryType: '61', inBondNumber, inBondCarrierCode: 'ZZZB', usPortOfDestination: '1704', value: '00025000', bondedCarrierId: '99-7777777', btaFdaIndicator: 'N' }),
        writeRecord(QP30, { actionCode: 'A', sequenceNumber: '0001', billIssuerCode: bill.issuerCode, billNumber: bill.billNumber }),
      ]
    : [
        writeRecord(QP10, { actionCode: 'B', inBondNumber }),
        writeRecord(QP30, { actionCode: 'D', sequenceNumber: '0001', billIssuerCode: bill.issuerCode, billNumber: bill.billNumber }),
      ];
  const message = writeRecord(QT95, {
    narrativeMessageTypeCode: accepted ? '02' : '01',
    narrativeMessageId: accepted ? '220' : 'B12',
    narrativeMessage: accepted ? 'ACCEPTED' : 'REJECTED',
  });
  return buildBatch({
    sender: { siteCode: '2704', idCode: 'ZZZ', password: 'X' },
    appId: 'QT',
    blocks: [{ port: '2704', filerCode: 'ZZZ', userData: scenarioTag(id), transactionLines: [...lines, message] }],
  }).join('\n');
}

describe('truck in-bond numbers and bills', () => {
  it('draws seven valid numbers from the truck base, apart from the ocean numbers', () => {
    const truck = TRUCK_IDS.map((id) => certTruckInbondNumber(params, id));
    expect(new Set(truck).size).toBe(7);
    for (const n of truck) {
      expect(n).toMatch(/^[0-9]{9}$/);
      expect(Number(n[8])).toBe(computeInbondCheckDigit(n.slice(0, 8)));
      expect(n.slice(0, 6)).toBe(params.inbondTruckNumberBase.slice(0, 6));
    }
    expect(truck).not.toContain(certInbondNumber(params, '091'));
  });

  it('gives each in-bond its own truck bill under the truck SCAC', () => {
    const bills = TRUCK_IDS.map((id) => certTruckBill(params, id));
    expect(new Set(bills.map((b) => b.billNumber)).size).toBe(7);
    for (const b of bills) {
      expect(b.issuerCode).toBe(params.inbondTruckCarrierCode);
      expect(b.billNumber.length).toBeLessThanOrEqual(12);
    }
  });
});

describe('truck in-bond adds (QP-Long)', () => {
  it('follows CBP list for entry types: 61, 63, 62, 62, 62, 61, 62', async () => {
    const types = [];
    for (const id of TRUCK_IDS) types.push(record((await generate(id)).lines, '10')[0].slice(3, 5));
    expect(types).toEqual(['61', '63', '62', '62', '62', '61', '62']);
  });

  it('sends a QP batch tagged with the scenario, under the truck carrier and bonded carrier', async () => {
    const { appId, lines, userData } = await generate('099');
    expect(appId).toBe('QP');
    expect(userData).toBe(scenarioTag('099'));
    const qp10 = record(lines, '10')[0];
    expect(qp10.slice(2, 3)).toBe('A');
    expect(qp10.slice(5, 14)).toBe(certTruckInbondNumber(params, '099'));
    expect(qp10.slice(17, 21)).toBe('ZZZB');
    expect(qp10).toContain(params.inbondTruckBondedCarrierId);
  });

  it('reports the truck conveyance: mode 30 from Canada, arriving at Detroit', async () => {
    const qp20 = record((await generate('099')).lines, '20')[0];
    expect(qp20.slice(2, 6)).toBe('ZZZB');
    expect(qp20.slice(6, 8)).toBe('30');
    expect(qp20.slice(8, 10)).toBe('CA');
    expect(qp20.slice(45, 49)).toBe('3801');
    expect(qp20.slice(49, 55)).toMatch(/^[0-9]{6}$/);
  });

  it('creates the truck bill: QP30 with our bill, QP40 laden in Toronto, shipper, consignee, cargo', async () => {
    const { lines } = await generate('101');
    const bill = certTruckBill(params, '101');
    const qp30 = record(lines, '30')[0];
    expect(qp30.slice(8, 12)).toBe(bill.issuerCode);
    expect(qp30.slice(12, 24).trim()).toBe(bill.billNumber);
    expect(record(lines, '32')[0].slice(2, 11).trim()).toBe(`${params.districtPortOfEntry}${params.filerCode}`);
    expect(record(lines, '40')[0].slice(2, 7)).toBe('01535');
    for (const id of ['50', '55', '65', '70', '71', '72']) expect(record(lines, id).length).toBeGreaterThan(0);
  });

  it('sends the T&E and IT in-bonds to the FIRMS code port, and the IE back out from Detroit', async () => {
    expect(record((await generate('099')).lines, '10')[0].slice(21, 25)).toBe(params.inbondFirmsPort);
    expect(record((await generate('101')).lines, '10')[0].slice(21, 25)).toBe(params.inbondFirmsPort);
    const ie = record((await generate('100')).lines, '10')[0];
    expect(ie.slice(21, 25)).toBe('3801');
    expect(ie.slice(25, 30)).toMatch(/^[0-9]{5}$/);
  });

  it('gives in-bond 2 several cargo description lines, and the others one', async () => {
    expect(record((await generate('100')).lines, '71').length).toBeGreaterThan(1);
    expect(record((await generate('101')).lines, '71').length).toBe(1);
  });

  it('refuses to build without the truck values CBP named', async () => {
    await expect(generate('099', [], { ...params, inbondTruckCarrierCode: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('099', [], { ...params, inbondTruckBondedCarrierId: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('099', [], { ...params, inbondTruckNumberBase: '' })).rejects.toThrow(RecordCodecError);
  });
});

describe('truck in-bond steps', () => {
  it('099: after the add is accepted, deletes in-bond 1 from bill 1', async () => {
    const { appId, lines } = await generate('099', [qt('099', 'add')]);
    expect(appId).toBe('QP');
    const bill = certTruckBill(params, '099');
    const qp10 = record(lines, '10')[0];
    expect(qp10.slice(2, 3)).toBe('B');
    expect(qp10.slice(5, 14)).toBe(certTruckInbondNumber(params, '099'));
    const qp30 = record(lines, '30')[0];
    expect(qp30.slice(2, 3)).toBe('D');
    expect(qp30.slice(8, 12)).toBe(bill.issuerCode);
    expect(qp30.slice(12, 24).trim()).toBe(bill.billNumber);
    expect(record(lines, '40')).toHaveLength(0);
  });

  it('099: sends the add again when CBP rejected it', async () => {
    const qp10 = record((await generate('099', [qt('099', 'add', false)])).lines, '10')[0];
    expect(qp10.slice(2, 3)).toBe('A');
  });

  it('099: stops once the delete is accepted', async () => {
    await expect(generate('099', [qt('099', 'add'), qt('099', 'delete')])).rejects.toThrow(/every step/);
  });

  it('100 to 105: stop once the add is accepted', async () => {
    await expect(generate('100', [qt('100', 'add')])).rejects.toThrow(/every step/);
    await expect(generate('105', [qt('105', 'add')])).rejects.toThrow(/every step/);
  });
});
