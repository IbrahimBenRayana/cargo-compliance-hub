/**
 * SG v2.6 Table 4-1 and the product code rules (Table 9-7, section 9.4),
 * asserted from the guide's own wording.
 */
import { describe, it, expect } from 'vitest';
import { FDA_COMMODITIES, allowedIndustryCodes } from '../commodities.js';
import { FDA_PRODUCT_CODE_PATTERN, isPriorNoticeProduct, parseFdaProductCode } from '../productCode.js';

describe('Table 4-1 industry codes by program and processing', () => {
  it.each([
    ['BIO', 'VAC', ['57']],
    ['COS', undefined, ['50', '53']],
    ['FOO', 'CCW', ['52']],
    ['VME', 'ADE', ['68']],
    ['TOB', 'FFM', ['98']],
    ['DRU', 'PHN', ['55']],
  ])('%s %s → %j', (program, processing, codes) => {
    expect(allowedIndustryCodes(program, processing)).toEqual(codes);
  });

  it('DEV NED and RED allow 73-92', () => {
    const expected = Array.from({ length: 20 }, (_, i) => String(73 + i));
    expect(allowedIndustryCodes('DEV', 'NED')).toEqual(expected);
    expect(allowedIndustryCodes('DEV', 'RED')).toEqual(expected);
  });

  it('RAD REP allows 94-97', () => {
    expect(allowedIndustryCodes('RAD', 'REP')).toEqual(['94', '95', '96', '97']);
  });

  it('food (non-CCW) expands "02-05, 07, 09, 12-18, 20-42, 45-46, 50, 52, 54, 69, 70, 71 or 72"', () => {
    const codes = allowedIndustryCodes('FOO', 'NSF')!;
    expect(codes).toHaveLength(4 + 2 + 7 + 23 + 2 + 3 + 4);
    for (const c of ['02', '05', '07', '09', '12', '18', '20', '42', '45', '46', '50', '52', '54', '69', '72']) {
      expect(codes).toContain(c);
    }
    for (const c of ['01', '06', '08', '10', '11', '19', '43', '44', '47', '51', '53', '55', '73']) {
      expect(codes).not.toContain(c);
    }
    expect(allowedIndustryCodes('FOO', 'PRO')).toEqual(codes);
    expect(allowedIndustryCodes('FOO', 'DSU')).toEqual(codes);
  });

  it('804 drops 58 that PRE/OTC/RND/INV allow', () => {
    expect(allowedIndustryCodes('DRU', 'PRE')).toContain('58');
    expect(allowedIndustryCodes('DRU', '804')).not.toContain('58');
  });

  it('returns undefined for a pair not in the table', () => {
    expect(allowedIndustryCodes('FOO', 'REP')).toBeUndefined();
    expect(allowedIndustryCodes('COS', 'NSF')).toBeUndefined();
    expect(allowedIndustryCodes('FDA', undefined)).toBeUndefined();
  });

  it('lists every program and every processing code once per program', () => {
    expect(new Set(FDA_COMMODITIES.map((r) => r.program))).toEqual(
      new Set(['BIO', 'COS', 'DRU', 'VME', 'FOO', 'DEV', 'RAD', 'TOB'])
    );
    const pairs = FDA_COMMODITIES.flatMap((r) => r.processing.map((p) => `${r.program}/${p.code}`));
    expect(new Set(pairs).size).toBe(pairs.length);
  });
});

describe('FDA product code structure (SG Table 9-7)', () => {
  it.each(['52AOJ51', '24AFT02', '20F-C99', '54B--01', '73KXX99'])('accepts %s', (code) => {
    expect(FDA_PRODUCT_CODE_PATTERN.test(code)).toBe(true);
  });

  it.each([
    ['52AOJ5', 'six characters'],
    ['52AOJ512', 'eight characters'],
    ['5XAOJ51', 'industry not numeric'],
    ['52A1J51', 'subclass a digit'],
    ['52AO151', 'process indicator a digit'],
    ['52AOJ-1', 'product has a dash'],
  ])('rejects %s (%s)', (code) => {
    expect(FDA_PRODUCT_CODE_PATTERN.test(code)).toBe(false);
  });

  it('splits a code into its parts', () => {
    expect(parseFdaProductCode('52aoj51')).toEqual({
      industry: '52',
      classCode: 'A',
      subclass: 'O',
      processIndicator: 'J',
      product: '51',
    });
  });
});

describe('Prior Notice product test (SG 9.4)', () => {
  it.each(['07', '09', '69', '70', '71', '72', '02', '05', '12', '18', '20', '42', '45', '46'])(
    'industry %s is PN whatever the class',
    (industry) => {
      expect(isPriorNoticeProduct(`${industry}A--01`)).toBe(true);
    }
  );

  it.each(['01', '06', '08', '10', '11', '19', '43', '44', '47', '53', '57', '73', '98'])(
    'industry %s is not PN',
    (industry) => {
      expect(isPriorNoticeProduct(`${industry}A--01`)).toBe(false);
    }
  );

  it('industry 50 is PN only for class C, D, E, F, G or L', () => {
    for (const c of ['C', 'D', 'E', 'F', 'G', 'L']) expect(isPriorNoticeProduct(`50${c}--01`)).toBe(true);
    for (const c of ['A', 'B', 'H', 'Y', '1']) expect(isPriorNoticeProduct(`50${c}--01`)).toBe(false);
  });

  it('industry 52 is PN only for class D (food contact substances are not)', () => {
    expect(isPriorNoticeProduct('52D--01')).toBe(true);
    expect(isPriorNoticeProduct('52AOJ51')).toBe(false);
  });

  it('industry 54 is PN only for subclass A, B, C, L or M', () => {
    for (const s of ['A', 'B', 'C', 'L', 'M']) expect(isPriorNoticeProduct(`54X${s}-01`)).toBe(true);
    for (const s of ['D', 'Y', '-']) expect(isPriorNoticeProduct(`54X${s}-01`)).toBe(false);
  });

  it('a malformed code is not PN (structure is reported separately)', () => {
    expect(isPriorNoticeProduct('07')).toBe(false);
  });
});
