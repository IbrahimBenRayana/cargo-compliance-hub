/**
 * In-bond certification scenarios 091-097 (docs/specs/native-inbond.md,
 * "Cert scenarios (Phase 1)"). Each Generate emits one QP or WP batch; the
 * step follows the last accepted QT/WT response for the current in-bond
 * number, a rejected step is retried, and a finished cycle restarts.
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

/** A WT answer to an event (WP10 + WT95). */
function wt(id: string, action: string, inBondNumber: string, accepted: boolean): string {
  return response('WT', id, [writeRecord(WP10, { actionCode: action, inBondNumber }), writeRecord(WT95, msg(accepted))]);
}

/** Generate a scenario with a response history; returns the app id and transaction lines. */
async function generate(id: string, history: string[] = [], p: CertParams = params) {
  const wire = (await SCENARIO_INDEX.get(id)!.run(p, { priorResponseText: history[history.length - 1], allResponseTexts: history })) as string[];
  for (const line of wire) expect(line).toHaveLength(80);
  const batch = parseBatch(wire);
  return { appId: batch.appId?.trim(), lines: batch.blocks[0].transactionLines, wire };
}

const qp10Action = (lines: string[]) => lines[0].slice(2, 3);
const wp10Action = (lines: string[]) => lines[0].slice(2, 3);

describe('certInbondNumber', () => {
  it('adds the scenario offset and ten per counter step, then the MOD-7 digit', () => {
    const p = { inbondNumberBase: '12345670', inbondNumberNext: 0 };
    expect(certInbondNumber(p, '091')).toBe(`12345671${12345671 % 7}`);
    expect(certInbondNumber(p, '097')).toBe(`12345677${12345677 % 7}`);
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
    const numbers = ['091', '092', '093', '094', '095', '096', '097'].map((id) => certInbondNumber(params, id));
    expect(new Set(numbers).size).toBe(7);
  });
});

describe('in-bond scenarios: first step', () => {
  for (const id of ['091', '092', '093', '094', '095', '096']) {
    it(`${id} starts with a QP add that the builder accepts`, async () => {
      const { appId, lines, wire } = await generate(id);
      expect(appId).toBe('QP');
      expect(qp10Action(lines)).toBe('A');
      expect(lines[0].slice(5, 14)).toBe(certInbondNumber(params, id));
      expect(wire[1].slice(59, 71).trimEnd()).toBe(scenarioTag(id));
      // QP-Long: conveyance, bill, our own second notify party, details.
      expect(lines.map((l) => l.slice(0, 2))).toEqual(['10', '20', '30', '32', '40', '50', '51', '55', '56', '65', '70', '71', '72']);
      expect(lines[3].slice(2, 11).trimEnd()).toBe(`${params.districtPortOfEntry}${params.filerCode}`);
    });
  }

  it('the add payloads build cleanly for every entry type', () => {
    for (const type of ['61', '62', '63'] as const) {
      expect(() => buildInbond(certInbondAdd(params, '091', type, certInbondNumber(params, '091')))).not.toThrow();
    }
  });

  it('refuses to build without the CBP-named carrier params', async () => {
    await expect(generate('091', [], { ...params, inbondBondedCarrierId: '' })).rejects.toThrow(RecordCodecError);
    await expect(generate('091', [], { ...params, inbondFirmsCode: '' })).rejects.toThrow(RecordCodecError);
  });
});

describe('in-bond scenarios: step progression', () => {
  it('091 arrives after an accepted add, at the destination port and FIRMS from params', async () => {
    const n = certInbondNumber(params, '091');
    const { appId, lines } = await generate('091', [qt('091', 'A', n, true)]);
    expect(appId).toBe('WP');
    expect(wp10Action(lines)).toBe('1');
    expect(lines[0].slice(3, 12)).toBe(n);
    expect(lines[0].slice(47, 51)).toBe(params.inbondFirmsCode);
    expect(lines[1].slice(2, 8)).toBe(params.applicabilityDate.slice(2));
    expect(lines[1].slice(14, 18)).toBe('3901');
  });

  it('091 starts over with the add once the arrival is accepted', async () => {
    const n = certInbondNumber(params, '091');
    const { appId, lines } = await generate('091', [qt('091', 'A', n, true), wt('091', '1', n, true)]);
    expect(appId).toBe('QP');
    expect(qp10Action(lines)).toBe('A');
  });

  it('092 goes add, arrive, export', async () => {
    const n = certInbondNumber(params, '092');
    expect(wp10Action((await generate('092', [qt('092', 'A', n, true)])).lines)).toBe('1');
    const third = await generate('092', [qt('092', 'A', n, true), wt('092', '1', n, true)]);
    expect(third.appId).toBe('WP');
    expect(wp10Action(third.lines)).toBe('5');
  });

  it('093 exports after the add', async () => {
    const n = certInbondNumber(params, '093');
    const { appId, lines } = await generate('093', [qt('093', 'A', n, true)]);
    expect(appId).toBe('WP');
    expect(wp10Action(lines)).toBe('5');
  });

  it('094 deletes the whole in-bond with a lone QP10 D', async () => {
    const n = certInbondNumber(params, '094');
    const { appId, lines } = await generate('094', [qt('094', 'A', n, true)]);
    expect(appId).toBe('QP');
    expect(lines).toHaveLength(1);
    expect(qp10Action(lines)).toBe('D');
    // An accepted delete starts the cycle again (CBP allows re-add after delete).
    const again = await generate('094', [qt('094', 'A', n, true), qt('094', 'D', n, true)]);
    expect(qp10Action(again.lines)).toBe('A');
  });

  it('095 transfers liability to the params carrier and bonded id', async () => {
    const n = certInbondNumber(params, '095');
    const { appId, lines } = await generate('095', [qt('095', 'A', n, true)]);
    expect(appId).toBe('WP');
    expect(wp10Action(lines)).toBe('A');
    expect(lines[1].slice(18, 22)).toBe(params.inbondCarrierCode);
    expect(lines[1].slice(22, 34).trimEnd()).toBe(params.inbondBondedCarrierId);
    expect(lines[1].slice(34, 53).trimEnd()).toBe('LOS ANGELES');
    expect(lines[1].slice(53, 55)).toBe('CA');
  });

  it('096 requests a diversion to a port other than the destination', async () => {
    const n = certInbondNumber(params, '096');
    const add = await generate('096');
    const destination = add.lines[0].slice(21, 25);
    const { appId, lines } = await generate('096', [qt('096', 'A', n, true)]);
    expect(appId).toBe('WP');
    expect(wp10Action(lines)).toBe('Z');
    expect(lines[1].slice(14, 18)).not.toBe(destination);
    expect(lines[1].slice(22, 34).trimEnd()).toBe(params.inbondBondedCarrierId);
  });

  it('retries a rejected step', async () => {
    const n = certInbondNumber(params, '092');
    // Rejected add: add again.
    expect(qp10Action((await generate('092', [qt('092', 'A', n, false)])).lines)).toBe('A');
    // Accepted add, rejected arrival: arrive again.
    const retry = await generate('092', [qt('092', 'A', n, true), wt('092', '1', n, false)]);
    expect(retry.appId).toBe('WP');
    expect(wp10Action(retry.lines)).toBe('1');
  });

  it('ignores responses for another in-bond number, so a counter bump starts over', async () => {
    const old = certInbondNumber(params, '091');
    const bumped = { ...params, inbondNumberNext: 1 };
    const { lines } = await generate('091', [qt('091', 'A', old, true)], bumped);
    expect(qp10Action(lines)).toBe('A');
    expect(lines[0].slice(5, 14)).toBe(certInbondNumber(bumped, '091'));
  });

  it('reads several envelopes in one response text and skips what does not parse', () => {
    const n = certInbondNumber(params, '092');
    const text = [qt('092', 'A', n, true), 'not a batch', wt('092', '1', n, true)].join('\n');
    expect(acceptedInbondSteps([text], n)).toEqual(['QP:A', 'WP:1']);
  });

  it('does not read a WT arrival as a QT delete', () => {
    const n = certInbondNumber(params, '094');
    expect(acceptedInbondSteps([wt('094', '1', n, true)], n)).toEqual(['WP:1']);
  });
});

describe('097: bad check digit', () => {
  it('is refused client-side by the builder, with evidence', async () => {
    const scenario = SCENARIO_INDEX.get('097')!;
    expect(scenario.kind).toBe('reject');
    expect(scenario.application).toBe('QP');
    const issues = (await scenario.run(params)) as ValidationIssue[];
    expect(issues).toHaveLength(1);
    const good = certInbondNumber(params, '097');
    const expected = computeInbondCheckDigit(good.slice(0, 8));
    expect(issues[0]).toMatchObject({ severity: 'F', field: 'InBond.inBondNumber' });
    expect(issues[0].message).toContain(`expected ${expected} (MOD-7)`);
  });
});
