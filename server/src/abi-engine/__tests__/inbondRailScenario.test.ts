/**
 * Rail sub-leg in-bond cert scenarios (112-118): CBP's fourth in-bond list.
 * Seven rail bills already arrived at their in-bond destination on a prior
 * (paperless 'V') in-bond; we add a subsequent in-bond to each, then delete,
 * export, arrive, divert and transfer. All values here are fakes.
 */
import { describe, it, expect } from 'vitest';
import { SCENARIO_INDEX, DRY_RUN_PARAMS, type CertParams } from '../scenarios/index.js';
import { certRailInbondNumber, certRailBills } from '../scenarios/inbondRail.js';
import { buildBatch, parseBatch, scenarioTag } from '../envelope/batch.js';
import { writeRecord, RecordCodecError } from '../records/codec.js';
import { computeInbondCheckDigit } from '../inbond/checkDigit.js';
import { QP10, QP30, QT95, WP10, WT95 } from '../inbond/recordDefs.js';

const params: CertParams = { ...DRY_RUN_PARAMS };
const RAIL_IDS = ['112', '113', '114', '115', '116', '117', '118'];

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

function addAnswer(id: string): string {
  const bill = certRailBills(params)[Number(id) - 112];
  return reply('QT', id, [
    writeRecord(QP10, { actionCode: 'A', inBondEntryType: '62', inBondNumber: certRailInbondNumber(params, id), inBondCarrierCode: 'ZZZR', usPortOfDestination: '1704', value: '00025000', bondedCarrierId: '99-5555555', btaFdaIndicator: 'N' }),
    writeRecord(QP30, { actionCode: 'A', sequenceNumber: '0001', billIssuerCode: bill.issuerCode, billNumber: bill.billNumber }),
    ok(QT95),
  ]);
}

function eventAnswer(id: string, action: string): string {
  const bill = certRailBills(params)[Number(id) - 112];
  const wp10 = action === '2' || action === '6'
    ? { actionCode: action, billIssuerCode: bill.issuerCode, billNumber: bill.billNumber }
    : { actionCode: action, inBondNumber: certRailInbondNumber(params, id) };
  return reply('WT', id, [writeRecord(WP10, wp10), ok(WT95)]);
}

describe('rail sub-leg in-bond numbers and bills', () => {
  it('draws 112-118 from the rail base, offsets 1 to 7, with the MOD-7 check digit', () => {
    const numbers = RAIL_IDS.map((id) => certRailInbondNumber(params, id));
    expect(numbers.map((n) => n.slice(0, 8))).toEqual(['99900301', '99900302', '99900303', '99900304', '99900305', '99900306', '99900307']);
    for (const n of numbers) expect(n[8]).toBe(String(computeInbondCheckDigit(n.slice(0, 8))));
    expect(certRailInbondNumber({ ...params, inbondNumberNext: 2 }, '112').slice(0, 8)).toBe('99900321');
  });

  it("reads CBP's seven rail bills with the prior in-bond each arrived on", () => {
    const bills = certRailBills(params);
    expect(bills).toHaveLength(7);
    expect(bills[0]).toEqual({ issuerCode: 'ZZZR', billNumber: 'JM999999R001', previousInBondNumber: 'VZZ99999001' });
    expect(bills[6].billNumber).toBe('JM999999R007');
  });

  it('accepts the list as CBP writes it, with a space after the slash', () => {
    const bills = certRailBills({ ...params, inbondRailBills: 'ZZZRJM999999R001/ VZZ99999001, ZZZRJM999999R002 / VZZ99999002' });
    expect(bills.map((b) => b.previousInBondNumber)).toEqual(['VZZ99999001', 'VZZ99999002']);
  });
});

describe('rail sub-leg adds (QP-Short)', () => {
  it('adds a subsequent in-bond to the bill: QP10, QP30 with the previous in-bond, our QP32; no QP20 or bill details', async () => {
    const { appId, lines, userData } = await generate('115');
    expect(appId).toBe('QP');
    expect(userData).toBe(scenarioTag('115'));
    expect(lines.map((l) => l.slice(0, 2))).toEqual(['10', '30', '32']);
    const qp10 = lines[0];
    expect(qp10.slice(2, 3)).toBe('A');
    expect(qp10.slice(5, 17).trim()).toBe(certRailInbondNumber(params, '115'));
    const qp30 = lines[1];
    expect(qp30.slice(8, 12)).toBe('ZZZR');
    expect(qp30.slice(12, 24).trim()).toBe('JM999999R004');
    expect(qp30.slice(56, 68).trim()).toBe('VZZ99999004'); // previous in-bond (INB-27)
    expect(qp30.slice(68, 78).trim()).toBe(''); // full bill quantity
    expect(lines[2].slice(2, 11).trim()).toBe('2704ZZZ');
  });

  it('puts the in-bond carrier and bonded carrier id from the card on the QP10', async () => {
    const { lines } = await generate('112');
    expect(lines[0]).toContain('ZZZR');
    expect(lines[0]).toContain('99-5555555');
  });

  it('nominates the four second notify parties on in-bond 3, in CBP order', async () => {
    const { lines } = await generate('114');
    const [qp32] = record(lines, '32');
    expect(qp32.slice(2, 6)).toBe('ZZZR'); // 3-6
    expect(qp32.slice(11, 15)).toBe('ZZZS'); // 12-15
    expect(qp32.slice(20, 27)).toBe('2704ZZZ'); // 21-27
    expect(qp32.slice(29, 33)).toBe('ZZZY'); // 30-33
  });

  it.each([
    ['112', '61', '3901'],
    ['113', '63', '3802'],
    ['114', '62', '1704'],
    ['115', '62', '1704'],
    ['116', '62', '1704'],
    ['117', '62', '5301'],
    ['118', '62', '1704'],
  ])('scenario %s is a type %s in-bond to %s', async (id, type, port) => {
    const { lines } = await generate(id);
    expect(lines[0].slice(3, 5)).toBe(type);
    expect(lines[0]).toContain(port);
  });
});

describe('rail sub-leg steps', () => {
  it('112 deletes in-bond 1 from its bill once the add is accepted', async () => {
    const { appId, lines } = await generate('112', [addAnswer('112')]);
    expect(appId).toBe('QP');
    expect(lines.map((l) => l.slice(0, 3))).toEqual(['10B', '30D']);
    expect(lines[1].slice(12, 24).trim()).toBe('JM999999R001');
  });

  it('113 exports in-bond 2 (5)', async () => {
    const { appId, lines } = await generate('113', [addAnswer('113')]);
    expect(appId).toBe('WP');
    expect(lines[0].slice(2, 3)).toBe('5');
  });

  it('115 arrives by bill (2) then exports by bill (6)', async () => {
    const a = await generate('115', [addAnswer('115')]);
    expect(a.lines[0].slice(2, 3)).toBe('2');
    const b = await generate('115', [addAnswer('115'), eventAnswer('115', '2')]);
    expect(b.lines[0].slice(2, 3)).toBe('6');
  });

  it('116 exports by container (7) after arriving by bill, naming the container from the card', async () => {
    const { lines } = await generate('116', [addAnswer('116'), eventAnswer('116', '2')]);
    expect(lines[0].slice(2, 3)).toBe('7');
    expect(lines[0]).toContain('JM999999R005');
    expect(lines[0]).toContain('ZZZU9999990');
  });

  it('116 will not export by container until the card names the container', async () => {
    await expect(generate('116', [addAnswer('116'), eventAnswer('116', '2')], { ...params, inbondRailContainerNumber: '' })).rejects.toThrow(RecordCodecError);
  });

  it('117 diverts (Z), arrives at the new destination, then exports', async () => {
    const z = await generate('117', [addAnswer('117')]);
    expect(z.lines[0].slice(2, 3)).toBe('Z');
    const arrive = await generate('117', [addAnswer('117'), eventAnswer('117', 'Z')]);
    expect(arrive.lines[0].slice(2, 3)).toBe('1');
    expect(arrive.lines.join('')).toContain('1704');
    const exp = await generate('117', [addAnswer('117'), eventAnswer('117', 'Z'), eventAnswer('117', '1')]);
    expect(exp.lines[0].slice(2, 3)).toBe('5');
  });

  it('118 transfers liability to the second bonded carrier (A), then arrives and exports', async () => {
    const t = await generate('118', [addAnswer('118')]);
    expect(t.lines[0].slice(2, 3)).toBe('A');
    expect(t.lines.join('')).toContain('ZZZX');
    expect(t.lines.join('')).toContain('99-4444444');
    const arrive = await generate('118', [addAnswer('118'), eventAnswer('118', 'A')]);
    expect(arrive.lines[0].slice(2, 3)).toBe('1');
  });

  it('refuses once every step is accepted', async () => {
    await expect(generate('113', [addAnswer('113'), eventAnswer('113', '5')])).rejects.toThrow(/bump the in-bond number counter/);
  });

  it('refuses without the seven rail bills on the card', async () => {
    await expect(generate('112', [], { ...params, inbondRailBills: '' })).rejects.toThrow(RecordCodecError);
  });
});
