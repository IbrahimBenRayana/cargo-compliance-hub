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

describe('bills and makers as CBP reads them', () => {
  const vessel = (b: any, master: string, house: string) => { b.modeOfTransport = '11'; b.manifest[0].carrier.code = 'MAEU'; b.manifest[0].bill = { type: 'M', mBOL: master, hBOL: house, groupBOL: 'N', houseIssuerCode: 'ABCD' }; };
  const pair = (was: (b: any) => void, now: (b: any) => void) => {
    const [a, b] = [structuredClone(entryBody()) as any, structuredClone(entryBody()) as any];
    was(a); now(b);
    return releaseDifferences(a, b);
  };
  it('sees another master over the same house bill, by sea and by air', () => {
    expect(pair((b) => vessel(b, 'MAEU11112222', 'H1'), (b) => vessel(b, 'MAEU33334444', 'H1'))).toEqual([expect.stringMatching(/^bills .*33334444/)]);
    const air = (b: any, master: string) => { b.modeOfTransport = '40'; b.manifest[0].bill = { type: 'M', mBOL: master, hBOL: 'H1', groupBOL: 'N' }; };
    expect(pair((b) => air(b, '16012345675'), (b) => air(b, '16099999995'))).toEqual([expect.stringMatching(/^bills/)]);
  });
  const truck = (b: any, bill: string, carrier: string) => { b.modeOfTransport = '30'; b.manifest[0].carrier.code = carrier; b.manifest[0].bill = { type: 'M', mBOL: bill, hBOL: bill, groupBOL: 'N' }; };
  it('sees another truck carrier, and knows one bill typed two ways', () => {
    expect(pair((b) => truck(b, '1234', 'ABCD'), (b) => truck(b, '1234', 'WXYZ'))).toEqual([expect.stringMatching(/^bills/)]);
    expect(pair((b) => truck(b, 'ABCD1234', 'ABCD'), (b) => truck(b, '1234', 'ABCD'))).toEqual([]);
  });
  it('knows one maker typed two ways', () => {
    const maker = (b: any, name: string, address: string) => Object.assign(item(b).parties.find((p: any) => p.type === 'manufacturer'), { name, address });
    expect(pair((b) => maker(b, 'Société Générale', '8  INDUSTRIAL RD'), (b) => maker(b, 'SOCIETE GENERALE', '8 Industrial Rd'))).toEqual([]);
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
