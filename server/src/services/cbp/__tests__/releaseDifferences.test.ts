import { describe, expect, it } from 'vitest';
import { entryBody } from '../../__tests__/fixtures/entryBody.js';
import { changesReleaseKey, releaseDifferences } from '../releaseDifferences.js';

const changed = (change: (b: any) => void) => {
  const was = structuredClone(entryBody()) as any;
  const now = structuredClone(was);
  change(now);
  return releaseDifferences(was, now);
};
const item = (b: any) => b.manifest[0].invoices[0].items[0];

describe('releaseDifferences', () => {
  it('says nothing about what only the summary needs, or how a thing was typed', () => {
    expect(changed(() => {})).toEqual([]);
    expect(changed((b) => {
      item(b).quantity1 = '7'; item(b).weight.gross = '9'; b.payment = { typeCode: 1 }; b.firms = 'Z999';
      item(b).htsNumber = item(b).htsNumber.replace(/^(\d{4})(\d{2})/, '$1.$2.');
      b.ior.number = ` ${b.ior.number.toLowerCase()} `;
      item(b).origin.country = item(b).origin.country.toLowerCase();
    })).toEqual([]);
  });

  it.each<[string, (b: any) => void, RegExp]>([
    ['importer', (b) => { b.ior.number = '98-7654321'; }, /^importer .*98-7654321/],
    ['consignee', (b) => { b.entryConsignee.taxId = '98-7654321'; }, /^consignee/],
    ['bill', (b) => { b.manifest[0].bill.mBOL = b.manifest[0].bill.hBOL = 'MAEU00009999'; }, /^bills .*MAEU00009999/],
    ['value', (b) => { item(b).values.totalValueOfGoods += 500; }, /^value/],
    ['currency', (b) => { item(b).values.currency = 'EUR'; }, /^value .*EUR/],
    ['country', (b) => { item(b).origin.country = 'VN'; }, /^countries of origin .*VN/],
    ['tariff', (b) => { item(b).htsNumber = '9403999045'; }, /^tariff numbers .*9403999045/],
    ['chapter 99', (b) => { item(b).additionalHtsNumbers = ['99038803']; }, /^tariff numbers .*99038803/],
    ['manufacturer', (b) => { item(b).parties.find((p: any) => p.type === 'manufacturer').name = 'OTHER MAKER'; }, /^manufacturers .*OTHER MAKER/],
  ])('names a different %s', (_what, change, words) => {
    expect(changed(change)).toEqual([expect.stringMatching(words)]);
  });

  it('notices value moved from one product to another', () => {
    const was = structuredClone(entryBody()) as any;
    was.manifest[0].invoices[0].items.push({ ...structuredClone(item(was)), htsNumber: '9403999045' });
    const now = structuredClone(was);
    item(now).values.totalValueOfGoods += 100;
    now.manifest[0].invoices[0].items[1].values.totalValueOfGoods -= 100;
    expect(releaseDifferences(was, now)).toEqual([expect.stringMatching(/^value per product/)]);
  });

  it('copes with a half-typed entry', () => {
    for (const now of [{}, { manifest: [{}] }, { manifest: [{ invoices: [{ items: [{}] }] }] }]) expect(releaseDifferences(entryBody() as any, now as any).length).toBeGreaterThan(0);
  });
});

describe('changesReleaseKey', () => {
  const was = { ...(entryBody() as any), entryNumber: 'ABC-1234567-6' };
  it('is about the number, type and port only', () => {
    expect(changesReleaseKey(was, { ...was, entryNumber: 'abc12345676', firms: 'Z999' })).toBe(false);
    expect(changesReleaseKey(was, { ...was, entryNumber: 'ABC-1234568-4' })).toBe(true);
    expect(changesReleaseKey(was, { ...was, entryNumber: undefined })).toBe(true);
    expect(changesReleaseKey(was, { ...was, entryType: '11' })).toBe(true);
    expect(changesReleaseKey(was, { ...was, location: { ...was.location, portOfEntry: '5301' } })).toBe(true);
  });
});
