/**
 * Who issued the bill (23-record columns 4-7). Vessel: mandatory for the
 * master bill and "always required" for a house bill (Entry Summary
 * Create/Update note h, ESF-156). Taken from what the filer typed, never guessed.
 */
import { describe, it, expect } from 'vitest';
import { migrateV1ToV2 } from '../payload/migrateV1.js';
import { enrichWithDuty, StaticRateSource } from '../duty/engine.js';
import { toAeEntrySummaryInput } from '../payload/toAeInput.js';
import { validateEntrySummary } from '../validate/entrySummary.js';
import { buildEntrySummary } from '../ae/builder.js';
import { RecordCodecError } from '../records/codec.js';
import { entryBody } from '../../services/__tests__/fixtures/entryBody.js';
import type { AbiBill } from '../../services/abi/types.js';

const NO = [{ code: 'NO', name: 'number' }];
const SEND = { strict: true, units: new Map([['8507600030', NO]]) };
function entry(bill: Partial<AbiBill>, carrier = 'MAEU', modeOfTransport = '11') {
  const b = entryBody();
  const mBOL = bill.mBOL ?? '';
  b.modeOfTransport = modeOfTransport;
  b.manifest[0].bill = { type: 'M', hBOL: mBOL, groupBOL: 'N', ...bill, mBOL };
  b.manifest[0].carrier.code = carrier;
  return b;
}
const bills = (...args: Parameters<typeof entry>) => migrateV1ToV2(entry(...args), SEND).entrySummary.manifests![0].bills;
function problems(...args: Parameters<typeof entry>): string[] {
  try {
    migrateV1ToV2(entry(...args), SEND);
    return [];
  } catch (err) {
    return (err as RecordCodecError).issues.map((i) => i.message);
  }
}

describe('master bill issuer on a vessel entry', () => {
  it.each([
    ['the carrier when the number has no code in it', { mBOL: '123456789' }, [{ type: 'M', issuerCode: 'MAEU', identifier: '123456789' }]],
    ['the code in front of a short number, when it is the carrier', { mBOL: 'MAEU12345678' }, [{ type: 'M', issuerCode: 'MAEU', identifier: '12345678' }]],
    ['the code in front of a long number', { mBOL: 'HLCU123456789012' }, [{ type: 'M', issuerCode: 'HLCU', identifier: '123456789012' }]],
    ['the issuer the filer typed', { mBOL: '123456789', issuerCode: 'HLCU' }, [{ type: 'M', issuerCode: 'HLCU', identifier: '123456789' }]],
    ['the issuer the filer typed, once, when the number repeats it', { mBOL: 'HLCU12345678', issuerCode: 'HLCU' }, [{ type: 'M', issuerCode: 'HLCU', identifier: '12345678' }]],
  ])('is %s', (_label, bill, expected) => expect(bills(bill)).toEqual(expected));

  it('is asked for when the number names another company than the carrier', () => {
    expect(problems({ mBOL: 'HLCU12345678' })).toEqual([expect.stringMatching(/starts with HLCU but the carrier is MAEU/)]);
  });

  it('passes the engine and lands in columns 4-19', async () => {
    const priced = await enrichWithDuty(migrateV1ToV2(entry({ mBOL: 'MAEU12345678' }), SEND), new StaticRateSource({ '8507600030': '3.4%' }), { applicabilityDate: '20260820' });
    const input = toAeEntrySummaryInput(priced, 'A');
    expect(validateEntrySummary(input)).toEqual([]);
    expect(buildEntrySummary(input).find((l) => l.startsWith('23'))!.slice(0, 19)).toBe('23MMAEU12345678    ');
  });
});

describe('house bill issuer on a vessel entry', () => {
  it('is the one the filer typed', () => {
    expect(bills({ mBOL: '123456789', hBOL: 'DMAL260068', houseIssuerCode: 'DMAL' })[1]).toEqual({ type: 'H', issuerCode: 'DMAL', identifier: '260068' });
  });
  it('is asked for, never taken from the carrier', () => {
    expect(problems({ mBOL: '123456789', hBOL: 'LEH260068' })).toEqual([expect.stringMatching(/house bill LEH260068.*SCAC/)]);
  });
});

describe('a house bill with the master\'s number', () => {
  const MASTER = { type: 'M', issuerCode: 'MAEU', identifier: '123456789' };
  it('is a second bill when another company issued it', () => {
    expect(bills({ mBOL: '123456789', hBOL: '123456789', houseIssuerCode: 'ABCD' })).toEqual([MASTER, { type: 'H', issuerCode: 'ABCD', identifier: '123456789' }]);
  });
  it.each([
    ['no issuer of its own', { hBOL: '123456789' }],
    ['the master\'s issuer', { hBOL: '123456789', houseIssuerCode: 'MAEU' }],
    ['the master\'s issuer in its number', { hBOL: 'MAEU123456789' }],
  ])('is the master bill again with %s', (_l, bill) => expect(bills({ mBOL: '123456789', ...bill })).toEqual([MASTER]));
});

describe('other modes', () => {
  it('leaves an air waybill without an issuer', () => {
    expect(bills({ mBOL: '99912345675' }, 'BA', '40')).toEqual([{ type: 'M', identifier: '99912345675' }]);
  });
  it('does not add the carrier to a truck bill', () => {
    expect(bills({ mBOL: '123456789' }, 'ABCD', '30')).toEqual([{ type: 'M', identifier: '123456789' }]);
  });
});

it('still prices an entry whose bill issuer is not settled', () => {
  expect(() => migrateV1ToV2(entry({ mBOL: 'HLCU12345678' }))).not.toThrow();
});
