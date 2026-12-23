/**
 * In-bond certification scenarios 091-097 follow CBP's in-bond test list
 * (Dec 15 2026): seven QP-Short adds against seven ocean bills on file,
 * then the arrivals, exports, diversion and transfer of liability CBP
 * asked for, once CBP has arrived the conveyance. Each Generate emits one
 * QP or WP batch; the step follows the last accepted QT/WT response for
 * the current in-bond (by number, or by bill for actions 2 and 6), and a
 * rejected step is retried. 098 is the client-side bad check digit.
 */
import { describe, it, expect } from 'vitest';
import { SCENARIO_INDEX, DRY_RUN_PARAMS, type CertParams } from '../scenarios/index.js';
import { certInbondNumber, certInbondAdd, acceptedInbondSteps } from '../scenarios/inbond.js';
import { buildBatch, parseBatch, scenarioTag } from '../envelope/batch.js';
import { writeRecord, RecordCodecError } from '../records/codec.js';
import { buildInbond } from '../inbond/builder.js';
import { computeInbondCheckDigit } from '../inbond/checkDigit.js';
import { QP10, QP30, QT95, WP10, WT95 } from '../inbond/recordDefs.js';
import type { ValidationIssue } from '../validate/entrySummary.js';

const params: CertParams = { ...DRY_RUN_PARAMS };

const response = (appId: 'QT' | 'WT', id: string, transactionLines: string[]): string =>
  buildBatch({
    sender: { siteCode: '1303', idCode: 'S7P', password: 'X' },
    appId,
    blocks: [{ port: '1303', filerCode: 'S7P', userData: scenarioTag(id), transactionLines }],
  }).join('\n');

const msg = (accepted: boolean) => ({
  narrativeMessageTypeCode: accepted ? '02' : '01',
  narrativeMessageId: accepted ? '001' : 'B12',
  narrativeMessage: accepted ? 'ACCEPTED' : 'REJECTED',
});

/** A QT answer to an add (QP10 A + QP30 + QT95) or a whole delete (QP10 D + QT95). */
function qt(id: string, action: 'A' | 'D', inBondNumber: string, accepted: boolean): string {
  const lines = action === 'D'
    ? [writeRecord(QP10, { actionCode: 'D', inBondNumber })]
    : [
        writeRecord(QP10, { actionCode: 'A', inBondEntryType: '61', inBondNumber, inBondCarrierCode: 'ZZZZ', usPortOfDestination: '3901', value: '00025000', bondedCarrierId: '99-9999999', btaFdaIndicator: 'N' }),
        writeRecord(QP30, { actionCode: 'A', sequenceNumber: '0001', billIssuerCode: 'ZZZZ', billNumber: 'MCL091000000' }),
      ];
  return response('QT', id, [...lines, writeRecord(QT95, msg(accepted))]);
}

/**
 * A QT answer shaped the way CBP really sends it: the A record carries no
 * application id (it is on the B record), and the 95 is "02 220 BILL
 * ACCEPTED FOR INBOND". Fake sender and bill.
 */
function cbpShapedAcceptedAdd(id: string): string {
  const inBondNumber = certInbondNumber(params, id);
  return [
    'A2704ZZZBCFX2J121526',
    `${'B  2704ZZZQT'.padEnd(59)}${scenarioTag(id)}`,
    writeRecord(QP10, { actionCode: 'A', inBondEntryType: '61', inBondNumber, inBondCarrierCode: 'ZZZZ', usPortOfDestination: '3901', value: '00025000', bondedCarrierId: '99-9999999', btaFdaIndicator: 'N' }),
    writeRecord(QP30, { actionCode: 'A', sequenceNumber: '0001', billIssuerCode: 'ZZZZ', billNumber: 'MCL091000000' }),
    '9502220 BILL ACCEPTED FOR INBOND',
    'Y  2704ZZZQT00003',
    'Z2704ZZZ      121526',
  ].map((l) => l.padEnd(80, ' ')).join('\n');
}

/** A WT answer to an event (WP10 + WT95); by-bill actions echo the bill instead of the number. */
function wt(id: string, action: string, inBondNumber: string, accepted: boolean, bill?: string): string {
  const wp10 = bill
    ? { actionCode: action, billIssuerCode: bill.slice(0, 4), billNumber: bill.slice(4) }
    : { actionCode: action, inBondNumber };
  return response('WT', id, [writeRecord(WP10, wp10), writeRecord(WT95, msg(accepted))]);
}

/** The bill CBP put on file for a scenario (091 is the first of the seven). */
const billFor = (id: string) => params.inbondBills.split(',')[Number(id) - 91];

/** Generate a scenario with a response history; returns the app id and transaction lines. */
async function generate(id: string, history: string[] = [], p: CertParams = params) {
  const wire = (await SCENARIO_INDEX.get(id)!.run(p, { priorResponseText: history[history.length - 1], allResponseTexts: history })) as string[];
  for (const line of wire) expect(line).toHaveLength(80);
  const batch = parseBatch(wire);
  return { appId: batch.appId?.trim(), lines: batch.blocks[0].transactionLines, wire };
}

const qp10Action = (lines: string[]) => lines[0].slice(2, 3);
const wp10Action = (lines: string[]) => lines[0].slice(2, 3);
/** WP20 port of arrival (positions 15-18). */
const wp20Port = (lines: string[]) => lines[1].slice(14, 18);

/** Accepted answers for every step before the one under test. */
const acceptedAdd = (id: string) => qt(id, 'A', certInbondNumber(params, id), true);

describe('certInbondNumber', () => {
  it('adds the scenario offset and ten per counter step, then the MOD-7 digit', () => {
    const p = { inbondNumberBase: '12345670', inbondNumberNext: 0 };
    expect(certInbondNumber(p, '091')).toBe(`12345671${12345671 % 7}`);
    expect(certInbondNumber(p, '098')).toBe(`12345678${12345678 % 7}`);
    expect(certInbondNumber({ ...p, inbondNumberNext: 3 }, '092')).toBe(`12345702${12345702 % 7}`);
  });

  it('zero pads short serials to 8 digits', () => {
    expect(certInbondNumber({ inbondNumberBase: '00000000', inbondNumberNext: 0 }, '091')).toBe('000000011');
  });

  it('refuses a bad base, a negative counter and a serial past 8 digits', () => {
    expect(() => certInbondNumber({ inbondNumberBase: '1234', inbondNumberNext: 0 }, '091')).toThrow(RecordCodecError);
    expect(() => certInbondNumber({ inbondNumberBase: '12345670', inbondNumberNext: -1 }, '091')).toThrow(RecordCodecError);
    expect(() => certInbondNumber({ inbondNumberBase: '99999999', inbondNumberNext: 0 }, '091')).toThrow(/8 digits/);
  });

  it('gives every scenario its own number', () => {
    const numbers = ['091', '092', '093', '094', '095', '096', '097', '098'].map((id) => certInbondNumber(params, id));
    expect(new Set(numbers).size).toBe(8);
  });
});

describe('the adds: QP-Short against the seven bills CBP put on file', () => {
  const types: Record<string, string> = { '091': '61', '092': '63', '093': '62', '094': '62', '095': '62', '096': '62', '097': '62' };

  for (const [id, type] of Object.entries(types)) {
    it(`${id} adds a type ${type} in-bond to bill ${Number(id) - 90} of the seven`, async () => {
      const { appId, lines, wire } = await generate(id);
      expect(appId).toBe('QP');
      expect(qp10Action(lines)).toBe('A');
      expect(lines[0].slice(3, 5)).toBe(type);
      expect(lines[0].slice(5, 14)).toBe(certInbondNumber(params, id));
      expect(wire[1].slice(59, 71).trimEnd()).toBe(scenarioTag(id));
      // QP-Short: no conveyance, no bill details; the bill and our own notify party only.
      expect(lines.map((l) => l.slice(0, 2))).toEqual(['10', '30', '32']);
      const bill = billFor(id);
      expect(lines[1].slice(8, 12)).toBe(bill.slice(0, 4));
      expect(lines[1].slice(12, 24).trimEnd()).toBe(bill.slice(4));
      expect(lines[2].slice(2, 11).trimEnd()).toBe(`${params.districtPortOfEntry}${params.filerCode}`);
    });
  }

  it('moves every add under the bonded carrier CBP named, for the full bill quantity', () => {
    const add = certInbondAdd(params, '094', '62', certInbondNumber(params, '094'));
    expect(add.carrierCode).toBe(params.inbondCarrierCode);
    expect(add.bondedCarrierId).toBe(params.inbondBondedCarrierId);
    expect(add.bills[0].inBondQuantity).toBeUndefined();
    expect(add.conveyance).toBeUndefined();
  });

  it('sends every T&E 62 to the port whose FIRMS code CBP gave, so arrivals there are valid', () => {
    for (const id of ['093', '094', '095', '097']) {
      expect(certInbondAdd(params, id, '62', certInbondNumber(params, id)).usPortOfDestination).toBe(params.inbondFirmsPort);
    }
  });

  it('sends in-bond 6 elsewhere first, since it is diverted to the FIRMS port', () => {
    expect(certInbondAdd(params, '096', '62', certInbondNumber(params, '096')).usPortOfDestination).not.toBe(params.inbondFirmsPort);
  });

  it('sends the IE 63 to the arrival port and the IT 61 with no foreign port', () => {
    expect(certInbondAdd(params, '092', '63', certInbondNumber(params, '092')).usPortOfDestination).toBe(params.inbondArrivalPort);
    expect(certInbondAdd(params, '091', '61', certInbondNumber(params, '091')).portOfForeignDestination).toBeUndefined();
  });

  it('refuses to build without the values CBP named', async () => {
    await expect(generate('091', [], { ...params, inbondBondedCarrierId: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('091', [], { ...params, inbondBills: 'ZZZCTM990000001' })).rejects.toThrow(/seven bills/);
    await expect(generate('092', [], { ...params, inbondArrivalPort: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('093', [], { ...params, inbondFirmsCode: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('093', [], { ...params, inbondFirmsPort: '' })).rejects.toThrow(/FIRMS code's port/);
    await expect(generate('097', [], { ...params, inbondTransferBondedCarrierId: '' })).rejects.toThrow(RecordCodecError);
  });
});

describe('the events, after CBP arrives the conveyance', () => {
  it('091 (IT 61) has no events: once the add is accepted it is done', async () => {
    await expect(generate('091', [acceptedAdd('091')])).rejects.toThrow(/every step/);
  });

  it("counts CBP's real QT answer (app id on the B record) as the accepted add", async () => {
    const answer = cbpShapedAcceptedAdd('091');
    expect(acceptedInbondSteps([answer], certInbondNumber(params, '091'))).toEqual(['QP:A']);
    await expect(generate('091', [answer])).rejects.toThrow(/every step/);
  });

  it('092 (IE 63) exports by in-bond number', async () => {
    const n = certInbondNumber(params, '092');
    const { appId, lines } = await generate('092', [acceptedAdd('092')]);
    expect(appId).toBe('WP');
    expect(wp10Action(lines)).toBe('5');
    expect(lines[0].slice(3, 12)).toBe(n);
    await expect(generate('092', [acceptedAdd('092'), wt('092', '5', n, true)])).rejects.toThrow(/every step/);
  });

  it('093 arrives at the destination with the FIRMS code, then exports', async () => {
    const n = certInbondNumber(params, '093');
    const arrive = await generate('093', [acceptedAdd('093')]);
    expect(wp10Action(arrive.lines)).toBe('1');
    expect(arrive.lines[0].slice(3, 12)).toBe(n);
    expect(arrive.lines[0].slice(47, 51)).toBe(params.inbondFirmsCode);
    expect(wp20Port(arrive.lines)).toBe((await generate('093')).lines[0].slice(21, 25));
    const exp = await generate('093', [acceptedAdd('093'), wt('093', '1', n, true)]);
    expect(wp10Action(exp.lines)).toBe('5');
  });

  for (const id of ['094', '095']) {
    it(`${id} arrives by bill (2), then exports by bill (6)`, async () => {
      const n = certInbondNumber(params, id);
      const bill = billFor(id);
      const arrive = await generate(id, [acceptedAdd(id)]);
      expect(wp10Action(arrive.lines)).toBe('2');
      expect(arrive.lines[0].slice(15, 19)).toBe(bill.slice(0, 4));
      expect(arrive.lines[0].slice(19, 31).trimEnd()).toBe(bill.slice(4));
      expect(arrive.lines[0].slice(47, 51)).toBe(params.inbondFirmsCode);
      // CBP's WT echoes the bill, not the in-bond number, for by-bill actions.
      const exp = await generate(id, [acceptedAdd(id), wt(id, '2', n, true, bill)]);
      expect(wp10Action(exp.lines)).toBe('6');
      expect(exp.lines[0].slice(19, 31).trimEnd()).toBe(bill.slice(4));
      await expect(generate(id, [acceptedAdd(id), wt(id, '2', n, true, bill), wt(id, '6', n, true, bill)])).rejects.toThrow(/every step/);
    });
  }

  it('096 diverts to a new port, then arrives there and exports', async () => {
    const n = certInbondNumber(params, '096');
    const destination = (await generate('096')).lines[0].slice(21, 25);
    const divert = await generate('096', [acceptedAdd('096')]);
    expect(wp10Action(divert.lines)).toBe('Z');
    const newPort = wp20Port(divert.lines);
    expect(newPort).not.toBe(destination);
    expect(newPort).toBe(params.inbondFirmsPort);
    expect(divert.lines[1].slice(22, 34).trimEnd()).toBe(params.inbondBondedCarrierId);
    const arrive = await generate('096', [acceptedAdd('096'), wt('096', 'Z', n, true)]);
    expect(wp10Action(arrive.lines)).toBe('1');
    expect(wp20Port(arrive.lines)).toBe(newPort);
    const exp = await generate('096', [acceptedAdd('096'), wt('096', 'Z', n, true), wt('096', '1', n, true)]);
    expect(wp10Action(exp.lines)).toBe('5');
  });

  it('097 transfers liability to the second carrier, then arrives and exports', async () => {
    const n = certInbondNumber(params, '097');
    const transfer = await generate('097', [acceptedAdd('097')]);
    expect(wp10Action(transfer.lines)).toBe('A');
    expect(transfer.lines[1].slice(18, 22)).toBe(params.inbondTransferCarrierCode);
    expect(transfer.lines[1].slice(22, 34).trimEnd()).toBe(params.inbondTransferBondedCarrierId);
    expect(transfer.lines[1].slice(34, 53).trimEnd()).toBe('NEWARK');
    expect(transfer.lines[1].slice(53, 55)).toBe('NJ');
    const arrive = await generate('097', [acceptedAdd('097'), wt('097', 'A', n, true)]);
    expect(wp10Action(arrive.lines)).toBe('1');
    const exp = await generate('097', [acceptedAdd('097'), wt('097', 'A', n, true), wt('097', '1', n, true)]);
    expect(wp10Action(exp.lines)).toBe('5');
  });
});

describe('event date and time', () => {
  it('uses the run clock in Eastern time when the console passes one (CBP sees the real event time)', async () => {
    const n = certInbondNumber(params, '093');
    const now = new Date('2026-12-16T15:04:05Z'); // 10:04:05 in New York
    const wire = (await SCENARIO_INDEX.get('093')!.run(params, { allResponseTexts: [acceptedAdd('093')], now })) as string[];
    const lines = parseBatch(wire).blocks[0].transactionLines;
    expect(lines[0].slice(3, 12)).toBe(n);
    expect(lines[1].slice(2, 8)).toBe('261216');
    expect(lines[1].slice(8, 14)).toBe('100405');
  });

  it('falls back to the applicability date, so dry runs stay byte stable', async () => {
    const { lines } = await generate('093', [acceptedAdd('093')]);
    expect(lines[1].slice(2, 8)).toBe(params.applicabilityDate.slice(2));
    expect(lines[1].slice(8, 14)).toBe('100000');
  });
});

describe('step progression', () => {
  it('retries a rejected step', async () => {
    const n = certInbondNumber(params, '093');
    expect(qp10Action((await generate('093', [qt('093', 'A', n, false)])).lines)).toBe('A');
    const retry = await generate('093', [acceptedAdd('093'), wt('093', '1', n, false)]);
    expect(wp10Action(retry.lines)).toBe('1');
  });

  it('ignores responses for another in-bond number, so a counter bump starts over', async () => {
    const old = certInbondNumber(params, '093');
    const bumped = { ...params, inbondNumberNext: 1 };
    const { lines } = await generate('093', [qt('093', 'A', old, true)], bumped);
    expect(qp10Action(lines)).toBe('A');
    expect(lines[0].slice(5, 14)).toBe(certInbondNumber(bumped, '093'));
  });

  it('counts a by-bill answer only once this in-bond number has been added', async () => {
    const bill = billFor('094');
    const old = certInbondNumber(params, '094');
    const bumped = { ...params, inbondNumberNext: 1 };
    const history = [qt('094', 'A', old, true), wt('094', '2', old, true, bill)];
    // After a counter bump the old bill answers belong to the old in-bond.
    expect(qp10Action((await generate('094', history, bumped)).lines)).toBe('A');
  });

  it('reads several envelopes in one response text and skips what does not parse', () => {
    const n = certInbondNumber(params, '093');
    const text = [qt('093', 'A', n, true), 'not a batch', wt('093', '1', n, true)].join('\n');
    expect(acceptedInbondSteps([text], n)).toEqual(['QP:A', 'WP:1']);
  });

  it('does not read a WT arrival as a QT delete', () => {
    const n = certInbondNumber(params, '093');
    expect(acceptedInbondSteps([qt('093', 'A', n, true), wt('093', '1', n, true)], n)).toEqual(['QP:A', 'WP:1']);
  });
});

describe('098: bad check digit', () => {
  it('is refused client-side by the builder, with evidence', async () => {
    const scenario = SCENARIO_INDEX.get('098')!;
    expect(scenario.kind).toBe('reject');
    expect(scenario.application).toBe('QP');
    const issues = (await scenario.run(params)) as ValidationIssue[];
    expect(issues).toHaveLength(1);
    const good = certInbondNumber(params, '098');
    const expected = computeInbondCheckDigit(good.slice(0, 8));
    expect(issues[0]).toMatchObject({ severity: 'F', field: 'InBond.inBondNumber' });
    expect(issues[0].message).toContain(`expected ${expected} (MOD-7)`);
  });
});
