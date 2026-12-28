import { describe, expect, it } from 'vitest';
import { entryBills, isfBills, isSameBill, newBills, typedReason } from '../sameBill.js';

const isf = (masterBol: string | null, houseBol: string | null = null, scacCode: string | null = 'MAEU', houseBillScac: string | null = null) => isfBills({ masterBol, houseBol, scacCode, houseBillScac });

describe('which bill an ISF is for', () => {
  it.each([
    [isf('MAEU123'), [{ number: 'MAEU123', issuer: 'MAEU' }]],
    [isf('123', 'HB-9', 'MAEU', 'HLCU'), [{ number: 'HB9', issuer: 'HLCU' }]],
    [isf('123', 'HLCU99', 'MAEU'), [{ number: 'HLCU99' }]],
    [isf('123', '99'), [{ number: '99' }]],
    [isf(null, ' '), []],
  ])('%j', (got, want) => expect(got).toEqual(want));
});

it('an entry can name several bills, and a half-typed one names none', () => {
  expect(entryBills({ modeOfTransport: '11', manifest: [
    { carrier: { code: 'MAEU' }, bill: { mBOL: 'MAEU1' } }, { carrier: { code: 'MAEU' }, bill: { mBOL: 'MAEU1', hBOL: 'X2', houseIssuerCode: 'HLCU' } }, { bill: {} }, {},
  ] })).toEqual([{ number: '1', issuer: 'MAEU' }, { number: 'X2', issuer: 'HLCU' }]);
  expect(entryBills({ modeOfTransport: '40', manifest: [{ bill: { mBOL: '999-12345675', hBOL: 'H100' } }] })).toEqual([{ number: 'H100', under: '99912345675' }]);
  for (const payload of [null, {}, { manifest: 'x' }]) expect(entryBills(payload)).toEqual([]);
});

it.each([
  [{ number: '123', issuer: 'MAEU' }, { number: 'MAEU123' }, true],
  [{ number: 'MAEU123' }, { number: '123' }, true],
  [{ number: 'MAEUSHAE1234' }, { number: 'SHAE1234' }, true],
  [{ number: 'MAEUSHAE1234' }, { number: 'SHAE1234', issuer: 'HLCU' }, false],
  [{ number: '123' }, { number: '123', issuer: 'HLCU' }, true],
  [{ number: '123', issuer: 'MAEU' }, { number: '123', issuer: 'HLCU' }, false],
  [{ number: '123' }, { number: '9123' }, false],
  [{ number: 'HB7654321', issuer: 'HLCU' }, { number: 'HB7654321' }, true],
  [{ number: 'SHAE1234567', issuer: 'HLCU' }, { number: 'SHAE1234567' }, true],
  [{ number: 'HLCU1234567', issuer: 'MAEU' }, { number: '1234567', issuer: 'HLCU' }, true],
  [{ number: 'SHAE1234567' }, { number: '1234567', issuer: 'HLCU' }, false],
  [{ number: 'H100', under: '99912345675' }, { number: 'H100', under: '99912345686' }, false],
  [{ number: 'H100', under: '99912345675' }, { number: 'H100', under: '99912345675' }, true],
])('%j and %j: %s', (a, b, same) => { expect(isSameBill(a, b)).toBe(same); expect(isSameBill(b, a)).toBe(same); });

it('a change is asked only about bills it adds', () => expect(newBills([{ number: '1' }, { number: '2' }], [{ number: '1' }])).toEqual([{ number: '2' }]));
it('a reason is a few words', () => expect([undefined, 7, '    ', 'ok', ' split shipment '].map(typedReason)).toEqual([undefined, undefined, undefined, undefined, 'split shipment']));
