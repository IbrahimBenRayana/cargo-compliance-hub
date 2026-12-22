/**
 * FTZ withdrawal in-bond cert scenarios (106-111): CBP's third in-bond list.
 * Thirteen bills over six in-bonds withdrawn from a foreign trade zone, then
 * deletes and events. All values here are fakes (ZZZ/Z999 codes, 999 bases).
 */
import { describe, it, expect } from 'vitest';
import { SCENARIO_INDEX, DRY_RUN_PARAMS, type CertParams } from '../scenarios/index.js';
import { certFtzInbondNumber, certFtzBills, containerCheckDigit } from '../scenarios/inbondFtz.js';
import { certTruckInbondNumber } from '../scenarios/inbondTruck.js';
import { buildBatch, parseBatch, scenarioTag } from '../envelope/batch.js';
import { writeRecord, RecordCodecError } from '../records/codec.js';
import { computeInbondCheckDigit } from '../inbond/checkDigit.js';
import { QP10, QP30, QT95, WP10, WT95 } from '../inbond/recordDefs.js';

const params: CertParams = { ...DRY_RUN_PARAMS };
const FTZ_IDS = ['106', '107', '108', '109', '110', '111'];

async function generate(id: string, history: string[] = [], p: CertParams = params) {
  const wire = (await SCENARIO_INDEX.get(id)!.run(p, { priorResponseText: history[history.length - 1], allResponseTexts: history })) as string[];
  for (const line of wire) expect(line).toHaveLength(80);
  const batch = parseBatch(wire);
  return { appId: batch.appId?.trim(), lines: batch.blocks[0].transactionLines, userData: batch.blocks[0].header.values.userData?.trim() };
}

const record = (lines: string[], id: string) => lines.filter((l) => l.startsWith(id));
const reply = (appId: 'QT' | 'WT', id: string, lines: string[]) =>
  buildBatch({
    sender: { siteCode: '2704', idCode: 'ZZZ', password: 'X' },
    appId,
    blocks: [{ port: '2704', filerCode: 'ZZZ', userData: scenarioTag(id), transactionLines: lines }],
  }).join('\n');
const ok = (def: typeof QT95) => writeRecord(def, { narrativeMessageTypeCode: '02', narrativeMessageId: '220', narrativeMessage: 'ACCEPTED' });
const no = (def: typeof QT95) => writeRecord(def, { narrativeMessageTypeCode: '01', narrativeMessageId: 'B12', narrativeMessage: 'REJECTED' });

/** CBP accepting (or not) an add: QP10 A plus one QP30 per bill. */
function addAnswer(id: string, accepted = true): string {
  const inBondNumber = certFtzInbondNumber(params, id);
  const bills = certFtzBills(params, id);
  return reply('QT', id, [
    writeRecord(QP10, { actionCode: 'A', inBondEntryType: '62', inBondNumber, inBondCarrierCode: 'Z999', usPortOfDestination: '1704', value: '00025000', bondedCarrierId: '99-6666666', btaFdaIndicator: 'N' }),
    ...bills.flatMap((b, i) => [writeRecord(QP30, { actionCode: 'A', sequenceNumber: String(i + 1).padStart(4, '0'), billIssuerCode: b.issuerCode, billNumber: b.billNumber }), accepted ? ok(QT95) : no(QT95)]),
  ]);
}

/** CBP accepting a delete: from the first bill (B) or the whole in-bond (D). */
function deleteAnswer(id: string, action: 'B' | 'D'): string {
  const inBondNumber = certFtzInbondNumber(params, id);
  const first = certFtzBills(params, id)[0];
  return reply('QT', id, action === 'B'
    ? [writeRecord(QP10, { actionCode: 'B', inBondNumber }), writeRecord(QP30, { actionCode: 'D', sequenceNumber: '0001', billIssuerCode: first.issuerCode, billNumber: first.billNumber }), ok(QT95)]
    : [writeRecord(QP10, { actionCode: 'D', inBondNumber }), ok(QT95)]);
}

/** CBP accepting an event; by-bill actions (2, 6) echo the bill instead of the number. */
function eventAnswer(id: string, action: string, billIndex = 0): string {
  const bill = certFtzBills(params, id)[billIndex];
  const wp10 = action === '2' || action === '6'
    ? { actionCode: action, billIssuerCode: bill.issuerCode, billNumber: bill.billNumber }
    : { actionCode: action, inBondNumber: certFtzInbondNumber(params, id) };
  return reply('WT', id, [writeRecord(WP10, wp10), ok(WT95)]);
}

describe('FTZ in-bond numbers, bills and containers', () => {
  it('draws six valid numbers from the FTZ base, apart from the truck numbers', () => {
    const numbers = FTZ_IDS.map((id) => certFtzInbondNumber(params, id));
    expect(new Set(numbers).size).toBe(6);
    for (const n of numbers) expect(Number(n[8])).toBe(computeInbondCheckDigit(n.slice(0, 8)));
    expect(numbers).not.toContain(certTruckInbondNumber(params, '099'));
  });

  it('splits the thirteen bills as CBP listed: 3, 2, 2, 2, 2, 2, all under the FTZ FIRMS code', () => {
    expect(FTZ_IDS.map((id) => certFtzBills(params, id).length)).toEqual([3, 2, 2, 2, 2, 2]);
    const all = FTZ_IDS.flatMap((id) => certFtzBills(params, id));
    expect(new Set(all.map((b) => b.billNumber)).size).toBe(13);
    for (const b of all) {
      expect(b.issuerCode).toBe(params.inbondFtzFirmsCode);
      expect(b.billNumber.length).toBeLessThanOrEqual(12);
      expect(b.containerNumber).toMatch(/^[A-Z]{3}U[0-9]{7}$/);
      expect(Number(b.containerNumber[10])).toBe(containerCheckDigit(b.containerNumber.slice(0, 10)));
    }
  });

  it('computes the ISO 6346 container check digit', () => {
    expect(containerCheckDigit('CSQU305438')).toBe(3);
  });
});

describe('FTZ withdrawal adds', () => {
  it('follows CBP list for entry types: 61, 62, 62, 62, 62, 63', async () => {
    const types = [];
    for (const id of FTZ_IDS) types.push(record((await generate(id)).lines, '10')[0].slice(3, 5));
    expect(types).toEqual(['61', '62', '62', '62', '62', '63']);
  });

  it('flags a zone withdrawal: bonded carrier SCAC on QP10, zone FIRMS on QP20, MOT 30, foreign port 99999, BTA N', async () => {
    const { appId, lines, userData } = await generate('106');
    expect(appId).toBe('QP');
    expect(userData).toBe(scenarioTag('106'));
    const qp10 = record(lines, '10')[0];
    expect(qp10.slice(17, 21)).toBe(params.inbondFtzCarrierCode);
    expect(qp10.slice(50, 51)).toBe('Y');
    expect(qp10).toContain(params.inbondFtzBondedCarrierId);
    const qp20 = record(lines, '20')[0];
    expect(qp20.slice(2, 6)).toBe(params.inbondFtzFirmsCode);
    expect(qp20.slice(6, 8)).toBe('30');
    expect(qp20.slice(45, 49)).toBe(params.inbondFtzPort);
    expect(qp20.slice(55, 59)).toBe(params.inbondFtzFirmsCode);
    for (const qp40 of record(lines, '40')) expect(qp40.slice(2, 7)).toBe('99999');
  });

  it('carries every bill of the in-bond, each in its own container', async () => {
    const { lines } = await generate('106');
    const bills = certFtzBills(params, '106');
    expect(record(lines, '30').map((l) => l.slice(12, 24).trim())).toEqual(bills.map((b) => b.billNumber));
    expect(record(lines, '65').map((l) => l.slice(2, 13))).toEqual(bills.map((b) => b.containerNumber));
    // QP72 is mandatory on withdrawals (INB-48): one per container, after its QP71.
    expect(record(lines, '72')).toHaveLength(bills.length);
    expect(lines.map((l) => l.slice(0, 2)).filter((r) => r === '71' || r === '72')).toEqual(bills.flatMap(() => ['71', '71', '71', '72']));
  });

  it('describes each container over several QP71 lines, as on the paper 7512, the first carrying the total', async () => {
    const { lines } = await generate('106');
    const qp71 = record(lines, '71').slice(0, 3);
    expect(qp71[0].slice(2, 12)).toBe('0000000100');
    expect(qp71[0].slice(12, 57).trim()).toBe('100 CTNS WOODEN FURNITURE, KNOCKED DOWN');
    // Later lines embed their counts in the text (Note 1, INB-47/48): the
    // piece counts still total the QP40 quantity.
    expect(qp71[1].slice(2, 12).trim()).toBe('');
    expect(qp71[1].slice(12, 57).trim()).toBe('60 CTNS DINING CHAIRS, SOLID OAK');
    expect(qp71[2].slice(12, 57).trim()).toBe('40 CTNS DINING TABLES, SOLID OAK');
  });

  it('carries a QP33 shipment reference on every withdrawn bill, after its QP32', async () => {
    const { lines } = await generate('106');
    const bills = certFtzBills(params, '106');
    const qp33 = record(lines, '33');
    expect(qp33.map((l) => l.slice(2, 5).trim())).toEqual(bills.map(() => 'CR'));
    expect(qp33.map((l) => l.slice(5, 35).trim())).toEqual(bills.map((b) => `WD${b.billNumber}`));
    const order = lines.map((l) => l.slice(0, 2));
    expect(order.indexOf('33')).toBe(order.indexOf('32') + 1);
  });

  it('sends the 61 and 62s to the FIRMS port, and the IE out from the zone port', async () => {
    expect(record((await generate('106')).lines, '10')[0].slice(21, 25)).toBe(params.inbondFirmsPort);
    expect(record((await generate('109')).lines, '10')[0].slice(21, 25)).toBe(params.inbondFirmsPort);
    expect(record((await generate('111')).lines, '10')[0].slice(21, 25)).toBe(params.inbondFtzPort);
  });

  it('refuses to build without the zone values CBP named', async () => {
    await expect(generate('106', [], { ...params, inbondFtzFirmsCode: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('106', [], { ...params, inbondFtzPort: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('106', [], { ...params, inbondFtzBondedCarrierId: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('106', [], { ...params, inbondFtzCarrierCode: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('106', [], { ...params, inbondFtzNumberBase: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('110', [], { ...params, inbondWarehouseFirmsCode: '' })).rejects.toThrow(RecordCodecError);
  });
});

describe('FTZ steps', () => {
  it('resends the add when CBP rejected it', async () => {
    expect(record((await generate('108', [addAnswer('108', false)])).lines, '10')[0].slice(2, 3)).toBe('A');
  });

  it('106: delete from bill 1 (B), then arrive the rest (1), then stop', async () => {
    const del = await generate('106', [addAnswer('106')]);
    expect(record(del.lines, '10')[0].slice(2, 3)).toBe('B');
    expect(record(del.lines, '30')).toHaveLength(1);
    expect(record(del.lines, '30')[0].slice(2, 3)).toBe('D');
    expect(record(del.lines, '30')[0].slice(12, 24).trim()).toBe(certFtzBills(params, '106')[0].billNumber);

    const arrive = await generate('106', [addAnswer('106'), deleteAnswer('106', 'B')]);
    expect(arrive.appId).toBe('WP');
    const wp10 = record(arrive.lines, '10')[0];
    expect(wp10.slice(2, 3)).toBe('1');
    expect(wp10.slice(47, 51)).toBe(params.inbondFirmsCode);
    expect(record(arrive.lines, '20')[0].slice(14, 18)).toBe(params.inbondFirmsPort);

    await expect(generate('106', [addAnswer('106'), deleteAnswer('106', 'B'), eventAnswer('106', '1')])).rejects.toThrow(/every step/);
  });

  it('107: deletes the whole in-bond (D), then stops', async () => {
    const del = await generate('107', [addAnswer('107')]);
    expect(record(del.lines, '10')[0].slice(2, 3)).toBe('D');
    expect(record(del.lines, '30')).toHaveLength(0);
    await expect(generate('107', [addAnswer('107'), deleteAnswer('107', 'D')])).rejects.toThrow(/every step/);
  });

  it('108: arrive (1), then export (5)', async () => {
    expect(record((await generate('108', [addAnswer('108')])).lines, '10')[0].slice(2, 3)).toBe('1');
    expect(record((await generate('108', [addAnswer('108'), eventAnswer('108', '1')])).lines, '10')[0].slice(2, 3)).toBe('5');
  });

  it('109: arrive by bill 8 (2) before exporting it (6), then arrive by bill 9 (2), export by container on bill 9 (7)', async () => {
    // CBP CERT, Dec 17 2026: an export before the arrival is rejected (166 EXPORT DATE BEFORE ARRIVAL DATE).
    const [bill8, bill9] = certFtzBills(params, '109');
    const h1 = [addAnswer('109')];
    const arrive8 = record((await generate('109', h1)).lines, '10')[0];
    expect(arrive8.slice(2, 3)).toBe('2');
    expect(arrive8.slice(19, 31).trim()).toBe(bill8.billNumber);
    expect(arrive8.slice(47, 51)).toBe(params.inbondFirmsCode);

    const h2 = [...h1, eventAnswer('109', '2', 0)];
    const six = record((await generate('109', h2)).lines, '10')[0];
    expect(six.slice(2, 3)).toBe('6');
    expect(six.slice(19, 31).trim()).toBe(bill8.billNumber);

    const h3a = [...h2, eventAnswer('109', '6', 0)];
    const two = record((await generate('109', h3a)).lines, '10')[0];
    expect(two.slice(2, 3)).toBe('2');
    expect(two.slice(19, 31).trim()).toBe(bill9.billNumber);
    expect(two.slice(47, 51)).toBe(params.inbondFirmsCode);

    const h3 = [...h3a, eventAnswer('109', '2', 1)];
    const seven = record((await generate('109', h3)).lines, '10')[0];
    expect(seven.slice(2, 3)).toBe('7');
    expect(seven.slice(3, 12)).toBe(certFtzInbondNumber(params, '109'));
    expect(seven.slice(19, 31).trim()).toBe(bill9.billNumber);
    expect(seven.slice(63, 74)).toBe(bill9.containerNumber);

    await expect(generate('109', [...h3, eventAnswer('109', '7')])).rejects.toThrow(/every step/);
  });

  it('110: arrive by container on bill 10 (3), divert to the warehouse port (Z), arrive there with its FIRMS (1)', async () => {
    const [bill10] = certFtzBills(params, '110');
    const h1 = [addAnswer('110')];
    const three = await generate('110', h1);
    const wp10 = record(three.lines, '10')[0];
    expect(wp10.slice(2, 3)).toBe('3');
    expect(wp10.slice(19, 31).trim()).toBe(bill10.billNumber);
    expect(wp10.slice(63, 74)).toBe(bill10.containerNumber);
    expect(wp10.slice(47, 51)).toBe(params.inbondFirmsCode);

    const h2 = [...h1, eventAnswer('110', '3')];
    const divert = await generate('110', h2);
    expect(record(divert.lines, '10')[0].slice(2, 3)).toBe('Z');
    expect(record(divert.lines, '20')[0].slice(14, 18)).toBe(params.inbondWarehousePort);

    const arrive = await generate('110', [...h2, eventAnswer('110', 'Z')]);
    expect(record(arrive.lines, '10')[0].slice(47, 51)).toBe(params.inbondWarehouseFirmsCode);
    expect(record(arrive.lines, '20')[0].slice(14, 18)).toBe(params.inbondWarehousePort);
  });

  it('111: export by container on bill 12 (7), then stops', async () => {
    const [bill12] = certFtzBills(params, '111');
    const seven = record((await generate('111', [addAnswer('111')])).lines, '10')[0];
    expect(seven.slice(2, 3)).toBe('7');
    expect(seven.slice(63, 74)).toBe(bill12.containerNumber);
    await expect(generate('111', [addAnswer('111'), eventAnswer('111', '7')])).rejects.toThrow(/every step/);
  });
});
