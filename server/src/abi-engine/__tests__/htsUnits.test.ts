/**
 * Reporting units on the 50-record (Entry Summary Create/Update ESF-96/97):
 * the unit must be the one the tariff asks for (F441/F442), and a tariff with
 * two units needs both quantities (F443). USITC unit texts are verbatim.
 */
import { describe, it, expect } from 'vitest';
import { cbpUnits, loadHtsUnits, lineQuantities, type HtsUnits } from '../refdata/htsUnits.js';
import { migrateV1ToV2 } from '../payload/migrateV1.js';
import { enrichWithDuty, StaticRateSource } from '../duty/engine.js';
import { toAeEntrySummaryInput } from '../payload/toAeInput.js';
import { buildEntrySummary } from '../ae/builder.js';
import { RecordCodecError } from '../records/codec.js';
import { entryBody } from '../../services/__tests__/fixtures/entryBody.js';

const codes = (units: string[]) => cbpUnits(units)?.map((u) => u.code) ?? null;

describe('cbpUnits', () => {
  it.each([
    [['kg'], ['KG']], [['No.'], ['NO']], [['doz.', 'kg'], ['DOZ', 'KG']], [['m²', 'kg'], ['M2', 'KG']], [['m2', 'm3'], ['M2', 'M3']],
    [['prs.'], ['PRS']], [['doz. prs.', 'kg'], ['DPR', 'KG']], [['kg', 'kg cmsc'], ['KG', 'CKG']], [['liters'], ['L']], [['pf.liters', 'liters'], ['PFL', 'L']],
    [['kg', 'Cu kg'], ['KG', 'CKG']], [['g', 'Au g'], ['G', 'CGM']], [['No.', 'Jwls.'], ['NO', 'JWL']], [['t'], ['T']], [['No. and kg'], ['NO', 'KG']],
  ])('%j is %j', (usitc, cbp) => expect(codes(usitc)).toEqual(cbp));

  it('does not guess a unit it cannot place, or a tariff that lists none', () => {
    for (const units of [['t adw'], ['doses'], ['kg', 'kg ttl sug'], [], ['']]) expect(cbpUnits(units)).toBeNull();
  });
});

describe('loadHtsUnits', () => {
  it('reads the 10-digit row, and the 8-digit row when there is none', async () => {
    const rows = [{ htsNumber: '8507600030', units: ['No.', 'kg'] }, { htsNumber: '39202000', units: ['kg'] }];
    const reader = { findMany: async ({ where }: { where: { htsNumber: { in: string[] } } }) => rows.filter((r) => where.htsNumber.in.includes(r.htsNumber)) };
    const units = await loadHtsUnits(reader, ['8507.60.0030', '3920200000', '9999999999']);
    expect(units.get('8507600030')?.map((u) => u.code)).toEqual(['NO', 'KG']);
    expect(units.get('3920200000')?.map((u) => u.code)).toEqual(['KG']);
    expect(units.get('9999999999')).toBeNull();
  });
});

const NO = { code: 'NO', name: 'number' };
const KG = { code: 'KG', name: 'kilograms' };
const read = (quantity1: string, quantity2: string | undefined, units: HtsUnits | null) => lineQuantities({ htsNumber: '8507600030', quantity1, quantity2 }, units);

describe('lineQuantities', () => {
  it('takes quantities stated in the tariff units', () => {
    expect(read('500 KG', undefined, [KG])).toEqual({ quantities: [{ code: 'KG', hundredths: 50000 }], problems: [] });
    expect(read('1,250.5 no', '80 kg', [NO, KG])).toEqual({ quantities: [{ code: 'NO', hundredths: 125050 }, { code: 'KG', hundredths: 8000 }], problems: [] });
  });

  it('never puts the tariff unit on a number saved without one', () => {
    expect(read('500', undefined, [KG])).toEqual({
      quantities: [{ hundredths: 50000 }],
      problems: ['the quantity "500" has no unit. HTS 8507600030 is reported in kilograms (KG). If it is in kilograms, write "500 KG".'],
    });
    expect(read('500 NO', '80', [NO, KG]).problems).toEqual([expect.stringMatching(/"80" has no unit.*kilograms \(KG\)/)]);
  });

  it.each([
    ['a unit the tariff does not use', '500 NO', undefined, [KG], /asks for the quantity in kilograms \(KG\), not NO/],
    ['a missing second quantity', '500 NO', undefined, [NO, KG], /needs a second quantity, in kilograms \(KG\)/],
    ['a second quantity the tariff has no place for', '500 KG', '20', [KG], /takes one quantity/],
    ['words', 'about 500', undefined, [KG], /is not a quantity/],
    ['no known unit and none typed', '500', undefined, null, /no reporting unit.*500 KG/],
  ] as const)('refuses %s', (_label, q1, q2, units, message) => {
    const { problems } = read(q1, q2, units as HtsUnits | null);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(message);
  });

  it('takes the typed unit when the tariff unit is not known', () => {
    expect(read('500 T', '20 CTN', null)).toEqual({ quantities: [{ code: 'T', hundredths: 50000 }, { code: 'CTN', hundredths: 2000 }], problems: [] });
  });
});

describe('the 50-record', () => {
  const body = (quantity1: string, quantity2?: string) => {
    const b = entryBody({ quantity: quantity1 });
    if (quantity2) b.manifest[0].invoices[0].items[0].quantity2 = quantity2;
    return b;
  };
  const strict = (units: HtsUnits | null) => ({ units: new Map([['8507600030', units]]), strict: true });

  it('carries both quantities with the tariff units, at their columns', async () => {
    const priced = await enrichWithDuty(migrateV1ToV2(body('500 NO', '1200.25 KG'), strict([NO, KG])), new StaticRateSource({ '8507600030': '3.4%' }), { applicabilityDate: '20260820' });
    const record = buildEntrySummary(toAeEntrySummaryInput(priced, 'A')).find((l) => l.startsWith('50'))!;
    expect(record.slice(35, 47)).toBe('000000050000');
    expect(record.slice(47, 50)).toBe('NO ');
    expect(record.slice(50, 62)).toBe('000000120025');
    expect(record.slice(62, 65)).toBe('KG ');
  });

  it('stops every line it cannot report, naming the line', () => {
    const b = body('500 NO');
    const item = b.manifest[0].invoices[0].items[0];
    b.manifest[0].invoices[0].items = [item, { ...item, quantity1: 'x' }];
    try {
      migrateV1ToV2(b, strict([NO, KG]));
      expect.unreachable();
    } catch (err) {
      const messages = (err as RecordCodecError).issues.map((i) => i.message);
      expect(messages).toHaveLength(3);
      expect(messages[0]).toMatch(/^Line 1: /);
      expect(messages[1]).toMatch(/^Line 2: /);
    }
  });

  it('never invents a unit when pricing without the tariff table', () => {
    expect(migrateV1ToV2(body('500')).entrySummary.lines[0].tariffs[0].uomCode1).toBeUndefined();
    expect(migrateV1ToV2(body('500 KG')).entrySummary.lines[0].tariffs[0].uomCode1).toBe('KG');
  });
});

describe('specific duty', () => {
  const duty = async (rate: string, tariff: Record<string, unknown>) => {
    const v2 = migrateV1ToV2(entryBody());
    Object.assign(v2.entrySummary.lines[0].tariffs[0], { uomCode1: undefined, quantity1Hundredths: undefined }, tariff);
    const priced = await enrichWithDuty(v2, new StaticRateSource({ '8507600030': rate }), { applicabilityDate: '20260820' });
    return priced.entrySummary.lines[0].tariffs[0].dutyCents;
  };
  const DOZ_KG = { uomCode1: 'DOZ', quantity1Hundredths: 1000, uomCode2: 'KG', quantity2Hundredths: 5000 };

  it('uses the quantity the rate is per, not always the first', async () => {
    expect(await duty('10¢/kg', DOZ_KG)).toBe(500);
    expect(await duty('10¢/doz.', DOZ_KG)).toBe(100);
  });
  it('converts exact multiples of the same unit', async () => {
    expect(await duty('10¢/kg', { uomCode1: 'T', quantity1Hundredths: 200 })).toBe(20000);
    expect(await duty('$2/1000', { uomCode1: 'NO', quantity1Hundredths: 500000 })).toBe(1000);
  });
  it('refuses to price when no quantity is in the rate unit', async () => {
    await expect(duty('10¢/kg', { uomCode1: 'NO', quantity1Hundredths: 500 })).rejects.toThrow(/duty rate is per kg/);
  });
});
