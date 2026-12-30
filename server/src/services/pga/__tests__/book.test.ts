/** What the FDA party book and product memory take (docs/specs/fda-pga.md, task 5). */
import { describe, expect, it } from 'vitest';
import { partySchema } from '../parties.js';
import { productSchema } from '../fda/products.js';

type Json = Record<string, unknown>;
const problems = (r: { success: boolean; error?: { issues: { path: (string | number)[]; message: string }[] } }) => r.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
const PARTY = { name: 'Shenzhen Foods Co', address1: '123 Pudong Ave', city: 'Shenzhen', country: 'CN' };
const party = (over: Json = {}) => partySchema.safeParse({ ...PARTY, ...over });

describe('partySchema', () => {
  it.each([
    ['DUNS', '12-345-6789', '123456789'], ['FEI', ' 3001234567 ', '3001234567'], ['FEI', '7', '7'],
    ['FFR', '123 4567 8901', '12345678901'], ['DEVICE_REG', '3001234567', '3001234567'], ['DRUG_REG', 'ab1234', 'AB1234'],
  ])('takes a %s typed as "%s"', (type, typed, value) => {
    expect(party({ identifiers: [{ type, value: typed }] }).data?.identifiers).toEqual([{ type, value }]);
  });

  it.each([
    ['DUNS', '12345678', /9 digits/], ['DUNS', '1234567890', /9 digits/], ['DUNS', '000000000', /9 digits/], ['DUNS', 'UNK', /9 digits/],
    ['FEI', '12345678901', /1 to 10 digits/], ['FEI', '30012A4567', /1 to 10 digits/], ['FEI', '0', /1 to 10 digits/],
    ['FFR', '1234567890', /11 digits/], ['DRUG_REG', 'x'.repeat(31), /30/], ['MID', 'CNSHEFOO123SHE', /number FDA uses/], ['EIN', '12-3456789', /number FDA uses/],
  ])('refuses a %s of "%s"', (type, value, message) => {
    const [first] = problems(party({ identifiers: [{ type, value }] }));
    expect(first).toMatch(/^identifiers\.0/);
    expect(first).toMatch(message);
  });

  it('leaves out a number not filled in, and refuses two of one kind', () => {
    expect(party({ identifiers: [{ type: 'FEI', value: ' ' }] }).data?.identifiers).toEqual([]);
    expect(problems(party({ identifiers: [{ type: 'FEI', value: '1' }, { type: 'FEI', value: '2' }] }))).toEqual([expect.stringMatching(/^identifiers\.1\.type: .*one/)]);
  });

  it('writes a U.S. and a Canadian address the way FDA reads it', () => {
    expect(party({ country: 'us', stateProvince: 'tx', zip: '77002-1234' }).data).toMatchObject({ country: 'US', stateProvince: 'TX', zip: '770021234' });
    expect(party({ country: 'CA', stateProvince: 'on', zip: 'k1a 0b1' }).data).toMatchObject({ stateProvince: 'ON', zip: 'K1A 0B1' });
  });

  it.each([
    [{ name: '' }, /^name/], [{ country: 'ZZ' }, /^country/], [{ country: 'US', stateProvince: 'ZZ' }, /^stateProvince.*state/],
    [{ country: 'CA', stateProvince: 'TX' }, /^stateProvince.*province/], [{ stateProvince: 'Guangdong' }, /^stateProvince.*3/],
    [{ country: 'US', zip: '7700' }, /^zip.*5 or 9/], [{ zip: '1234567890' }, /^zip.*9/], [{ aptSuite: '123456' }, /^aptSuite.*5/],
    [{ name: '深圳食品' }, /^name.*English/], [{ name: 'X'.repeat(106) }, /^name.*too long/],
    [{ contact: { phone: '12' } }, /^contact\.phone/], [{ contact: { email: 'a@b.com, c@d.com' } }, /^contact\.email/],
  ])('says what is wrong with %j', (over, message) => {
    expect(problems(party(over))).toEqual([expect.stringMatching(message)]);
  });

  it('takes accents, which are sent as plain letters', () => {
    expect(party({ name: 'Café São Paulo Ltda' }).success).toBe(true);
  });
});

const PRODUCT = { description: 'Roasted seaweed snack', program: 'FOO', processing: 'PRO', productCode: '37KGT15', countryOfProduction: 'KR' };
const ID = '7b0f3c1e-5b1c-4d38-9f0c-0d5f3f2a1b11';
const product = (over: Json = {}) => productSchema.safeParse({ ...PRODUCT, ...over });

describe('productSchema', () => {
  it('takes a product and writes its codes one way', () => {
    expect(product({ htsNumber: '2008.99.61 00', productCode: ' 37kgt15 ', sku: 'SW-1' }).data).toMatchObject({ agency: 'FDA', htsNumber: '2008996100', productCode: '37KGT15', sku: 'SW-1', parties: [], affirmations: [] });
  });

  it.each([
    [{ description: '' }, /^description/], [{ program: 'TOB' }, /^program/], [{ processing: 'CCX' }, /^processing/], [{ processing: null }, /^processing/],
    [{ productCode: '37KGT' }, /^productCode.*7 characters/], [{ productCode: '53LCY05' }, /^productCode.*Industry 53/], [{ htsNumber: '20' }, /^htsNumber/],
    [{ intendedUseCode: '999.999' }, /^intendedUseCode/], [{ intendedUseCode: 'UNK' }, /^intendedUseCode/],
    [{ affirmations: [{ code: 'ZZZ', value: '1' }] }, /^affirmations\.0\.code/], [{ affirmations: [{ code: 'FCE' }] }, /^affirmations\.0\.value/],
    [{ affirmations: [{ code: 'VFT', value: '123W' }] }, /^affirmations\.0\.code.*shipment/],
    [{ affirmations: [{ code: 'PFR', value: '12345678901', role: 'MF' }] }, /^affirmations\.0\.role/],
    [{ parties: [{ role: 'ZZZ', partyId: ID }] }, /^parties\.0\.role/],
    [{ parties: [{ role: 'MF', partyId: ID }, { role: 'MF', partyId: ID }] }, /^parties\.1\.role/],
  ])('says what is wrong with %j', (over, message) => {
    expect(problems(product(over))).toEqual([expect.stringMatching(message)]);
  });

  it('takes no processing code for a cosmetic', () => {
    expect(product({ program: 'COS', processing: null, productCode: '53LCY05', intendedUseCode: null }).success).toBe(true);
  });
});
