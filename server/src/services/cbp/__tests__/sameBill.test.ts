import { describe, expect, it } from 'vitest';
import { entryBills, isfBills, isSameBill, newBills, typedReason } from '../sameBill.js';

const isf = (masterBol: string | null, houseBol: string | null = null, scacCode: string | null = 'MAEU', houseBillScac: string | null = null) => isfBills({ masterBol, houseBol, scacCode, houseBillScac });

describe('which bill an ISF is for', () => {
  it.each([
    [isf('MAEU123'), [{ number: 'MAEU123', issuer: 'MAEU' }]],
    [isf('123', 'HB-9', 'MAEU', 'HLCU'), [{ number: 'HB9', issuer: 'HLCU' }]],
    [isf('123', 'HLCU99', 'MAEU'), [{ number: 'HLCU99', issuer: 'HLCU' }]],
    [isf('123', '99'), [{ number: '99', issuer: 'MAEU' }]],
    [isf(null, ' '), []],
  ])('%j', (got, want) => expect(got).toEqual(want));
});

it('an entry can name several bills, and a half-typed one names none', () => {
  expect(entryBills({ modeOfTransport: '11', manifest: [
    { carrier: { code: 'MAEU' }, bill: { mBOL: 'MAEU1' } }, { carrier: { code: 'MAEU' }, bill: { mBOL: 'MAEU1', hBOL: 'X2', houseIssuerCode: 'HLCU' } }, { bill: {} }, {},
  ] })).toEqual([{ number: '1', issuer: 'MAEU' }, { number: 'X2', issuer: 'HLCU' }]);
  for (const payload of [null, {}, { manifest: 'x' }]) expect(entryBills(payload)).toEqual([]);
});

it.each([
  [{ number: '123', issuer: 'MAEU' }, { number: 'MAEU123' }, true],
  [{ number: 'MAEU123' }, { number: '123' }, true],
  [{ number: '123' }, { number: '123', issuer: 'HLCU' }, true],
  [{ number: '123', issuer: 'MAEU' }, { number: '123', issuer: 'HLCU' }, false],
  [{ number: '123' }, { number: '9123' }, false],
])('%j and %j: %s', (a, b, same) => { expect(isSameBill(a, b)).toBe(same); expect(isSameBill(b, a)).toBe(same); });

it('a change is asked only about bills it adds', () => expect(newBills([{ number: '1' }, { number: '2' }], [{ number: '1' }])).toEqual([{ number: '2' }]));
it('a reason is a few words', () => expect([undefined, 7, '    ', 'ok', ' split shipment '].map(typedReason)).toEqual([undefined, undefined, undefined, undefined, 'split shipment']));
