/** An entry started from an ISF carries what the ISF already says; values and quantities stay for the filer. */
import { describe, it, expect } from 'vitest';
import { prefillFromFiling } from '../abiDocumentMapper.js';
import { entryDataIssues, saveABIDocumentSchema } from '../../schemas/abiDocument.js';

const WORKS = { name: 'Example Works', address1: '88 Mill Road', address2: 'Building 4', city: 'Shenzhen', zip: '518057', country: 'CN' };
const OTHER = { name: 'Second Works', address1: '9 Quay St', city: 'Hanoi', country: 'VN' };
const SELLER = { name: 'Example Trading', address1: '1 Port Road', city: 'Hong Kong', country: 'HK' };
const BUYER = { name: 'Example Imports', address1: '1 Main St', city: 'Los Angeles', state: 'CA', zip: '90001', country: 'US' };
const filing = (over: Record<string, unknown> = {}) => ({
  importerName: 'Example Imports', importerNumber: '12-3456789',
  consigneeName: 'Example Imports', consigneeNumber: '123456789',
  consigneeAddress: { ...BUYER, address2: 'Suite 410' },
  manufacturer: [WORKS], seller: SELLER, buyer: BUYER,
  masterBol: 'ABCD12345678', houseBol: 'LEH260068', scacCode: 'ABCD', houseBillScac: 'DMAL',
  commodities: [{ htsCode: '8507.60.0030', countryOfOrigin: 'cn', description: 'Battery packs', quantity: 10, quantityUOM: 'CTN', value: { amount: 500, currency: 'USD' } }],
  ...over,
});
const lines = (f: Record<string, unknown>) => (prefillFromFiling(f) as any).manifest?.[0]?.invoices?.[0]?.items;

describe('prefillFromFiling', () => {
  it('carries the consignee street and writes the tax number as CBP does', () => {
    expect(prefillFromFiling(filing()).entryConsignee).toEqual({
      name: 'Example Imports', taxId: '12-3456789', address: '1 Main St, Suite 410', city: 'Los Angeles', state: 'CA', postalCode: '90001', country: 'US',
    });
  });

  it.each([
    [{ street: '5 Old St' }, '5 Old St'], [{ address: '6 Older St' }, '6 Older St'], [{ address1: '7 New St', address2: '' }, '7 New St'],
  ])('reads the street from %j', (consigneeAddress, address) => {
    expect(prefillFromFiling(filing({ consigneeAddress })).entryConsignee?.address).toBe(address);
  });

  it('writes the importer number as CBP does, on the importer and the bond', () => {
    const p = prefillFromFiling(filing({ importerNumber: '123456789', bondType: 'continuous' }));
    expect([p.ior?.number, p.bond?.taxId]).toEqual(['12-3456789', '12-3456789']);
  });

  it('carries the U.S. port and the container mode, and guesses neither', () => {
    const p = prefillFromFiling(filing({ foreignPortOfUnlading: '1303', containers: [{ number: 'ABCU1234567', type: 'CN' }] })) as any;
    expect([p.modeOfTransport, p.manifest[0].ports]).toEqual(['11', { portOfUnlading: '1303' }]);
    expect(p.location).toBeUndefined();
    expect(saveABIDocumentSchema.safeParse({ payload: p }).success).toBe(true);
    const none = prefillFromFiling(filing({ foreignPortOfUnlading: 'LAX', containers: [] })) as any;
    expect([none.modeOfTransport, none.manifest[0].ports]).toEqual([undefined, undefined]);
  });

  it('keeps a number it cannot read as typed', () => {
    expect(prefillFromFiling(filing({ consigneeNumber: 'PENDING' })).entryConsignee?.taxId).toBe('PENDING');
  });

  it('makes a line per commodity with its parties, and leaves values, quantities and weight blank', () => {
    const [line, ...rest] = lines(filing());
    expect(rest).toEqual([]);
    expect(line).toMatchObject({ htsNumber: '8507600030', description: 'Battery packs', origin: { country: 'CN' } });
    // The street line only: the manufacturer ID takes its number from it.
    expect(line.parties).toEqual([
      { type: 'manufacturer', name: 'Example Works', address: '88 Mill Road', city: 'Shenzhen', postalCode: '518057', country: 'CN' },
      { type: 'seller', name: 'Example Trading', address: '1 Port Road', city: 'Hong Kong', country: 'HK' },
      { type: 'buyer', name: 'Example Imports', address: '1 Main St', city: 'Los Angeles', state: 'CA', postalCode: '90001', country: 'US' },
    ]);
    expect(line.values.totalValueOfGoods).toBeUndefined();
    expect(line.quantity1).toBeUndefined();
    expect(line.weight).toBeUndefined();
  });

  it('gives each line its own manufacturer, and none when the ISF does not say which', () => {
    const c = { htsCode: '850760', countryOfOrigin: 'CN' };
    const [a, b, d] = lines(filing({ manufacturer: [WORKS, OTHER], commodities: [{ ...c, manufacturerIndex: 0 }, { ...c, manufacturerIndex: 1 }, c] }));
    const maker = (l: any) => l.parties.find((p: any) => p.type === 'manufacturer')?.name;
    expect([maker(a), maker(b), maker(d)]).toEqual(['Example Works', 'Second Works', undefined]);
  });

  it('carries the vessel name in full, for the filer to shorten if CBP\'s 20 characters are too few', () => {
    const long = 'EXAMPLE STAR OF THE PACIFIC';
    const p = prefillFromFiling(filing({ vesselName: long })) as any;
    expect(p.manifest[0].carrier).toEqual({ code: 'ABCD', vesselName: long });
    expect(entryDataIssues(p).map((i) => i.message)).toContain('Carrier, vessel name: At most 20 characters');
  });

  it('carries who issued the house bill', () => {
    expect((prefillFromFiling(filing()) as any).manifest[0].bill).toMatchObject({ hBOL: 'LEH260068', houseIssuerCode: 'DMAL' });
  });

  it('adds no invoice when the ISF lists no goods', () => {
    expect((prefillFromFiling(filing({ commodities: [] })) as any).manifest[0].invoices).toBeUndefined();
  });

  it('can be saved as a draft', () => {
    expect(saveABIDocumentSchema.safeParse({ payload: prefillFromFiling(filing()) }).success).toBe(true);
  });
});
