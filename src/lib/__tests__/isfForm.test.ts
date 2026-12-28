import { describe, it, expect } from 'vitest';
import { toCommodityForms, toContainerForms, toCommodityForm, normalizeContainerType, withManufacturers, manufacturerLineErrors } from '../isfForm';

const emptyC = () => ({ htsCode: '', description: '', countryOfOrigin: '', quantity: '', quantityUOM: 'PKG', weight: '', weightUOM: 'K' });
const emptyK = () => ({ number: '', type: 'CN' });

describe('ISF form hydration (audit UFF-01)', () => {
  it('keeps every commodity line', () => {
    const stored = [
      { htsCode: '850760', countryOfOrigin: 'CN', quantity: 10, quantityUOM: 'CTN', weight: { value: 100, unit: 'K' } },
      { htsCode: '850650', countryOfOrigin: 'CN', quantity: 5, quantityUOM: 'PCS' },
    ];
    const forms = toCommodityForms(stored, emptyC);
    expect(forms).toHaveLength(2);
    expect(forms.map((f) => f.htsCode)).toEqual(['850760', '850650']);
  });

  it('keeps the stored quantity unit (CTN stays CTN)', () => {
    expect(toCommodityForm({ quantityUOM: 'CTN', weight: { unit: 'K' } }).quantityUOM).toBe('CTN');
  });

  it('only defaults the unit when none is stored', () => {
    expect(toCommodityForm({ weight: { unit: 'L' } }).quantityUOM).toBe('PCS');
    expect(toCommodityForm({}).quantityUOM).toBe('PKG');
  });

  it('keeps every container', () => {
    const forms = toContainerForms([{ number: 'MSKU1', type: '40HC' }, { number: 'MSKU2', type: '20' }], emptyK);
    expect(forms).toEqual([{ number: 'MSKU1', type: '40HC' }, { number: 'MSKU2', type: '20' }]);
  });

  it('starts with one empty line when nothing is stored', () => {
    expect(toCommodityForms(undefined, emptyC)).toEqual([emptyC()]);
    expect(toContainerForms([], emptyK)).toEqual([emptyK()]);
  });
});

describe('container types (audit FNA-14)', () => {
  it('maps legacy UI values to the types the server accepts', () => {
    expect(normalizeContainerType('40H')).toBe('40HC');
    expect(normalizeContainerType('45')).toBe('45HC');
    expect(normalizeContainerType('20')).toBe('20');
  });
});

describe('isImporterIdentifier', () => {
  it('accepts EIN, CBP-assigned and SSN forms', async () => {
    const { isImporterIdentifier } = await import('../isfForm');
    expect(isImporterIdentifier('57-123456789')).toBe(true);
    expect(isImporterIdentifier('57-1234567')).toBe(true);
    expect(isImporterIdentifier('261015-AB123')).toBe(true);
    expect(isImporterIdentifier('123-45-6789')).toBe(true);
  });
  it('rejects anything else', async () => {
    const { isImporterIdentifier } = await import('../isfForm');
    expect(isImporterIdentifier('ACME')).toBe(false);
    expect(isImporterIdentifier('12-34')).toBe(false);
  });
});

describe('manufacturer link (audit UFF-M2)', () => {
  it('keeps which manufacturer each line belongs to', () => {
    expect(toCommodityForm({ htsCode: '850650', manufacturerIndex: 1 }).manufacturerIndex).toBe(1);
    expect(toCommodityForm({ htsCode: '850650' }).manufacturerIndex).toBeUndefined();
  });
});

describe('which manufacturer made each line', () => {
  const line = (htsCode: string, manufacturerIndex?: number) => ({ ...emptyC(), htsCode, countryOfOrigin: 'CN', ...(manufacturerIndex !== undefined && { manufacturerIndex }) });
  const maker = (name: string, ...hts: string[]) => ({ name, items: hts.map((htsCode) => ({ htsCode, countryOfOrigin: 'CN' })) });
  const indexes = (lines: { manufacturerIndex?: number }[]) => lines.map((l) => l.manufacturerIndex);

  it('is read from the manufacturers when the lines do not say', () => {
    expect(indexes(withManufacturers([line('847130'), line('610910')], [maker('A', '847130'), maker('B', '610910')]))).toEqual([0, 1]);
  });
  it('keeps what a line says', () => {
    expect(indexes(withManufacturers([line('847130', 1)], [maker('A', '847130'), maker('B')]))).toEqual([1]);
  });
  it('is left open when nothing says it, or two manufacturers list the line', () => {
    expect(indexes(withManufacturers([line('847130'), line('610910')], [maker('A', '847130'), maker('B', '847130')]))).toEqual([undefined, undefined]);
  });
  it('is not needed with one manufacturer', () => {
    expect(indexes(withManufacturers([line('847130')], [maker('A', '847130')]))).toEqual([undefined]);
    expect(manufacturerLineErrors([line('847130')], ['A'])).toEqual({});
  });
  it('must be chosen for every line, and every manufacturer needs one', () => {
    expect(manufacturerLineErrors([line('847130', 0), line('610910')], ['A', 'B'])).toEqual({
      'commodities.1.manufacturerIndex': 'Choose which manufacturer made this line',
    });
    expect(manufacturerLineErrors([line('847130', 0), line('610910', 0)], ['A', ''])).toEqual({
      'manufacturers.1': 'Manufacturer 2 has no line. Choose the lines it made, or remove it on the Trade parties step.',
    });
  });
});
