/**
 * An ISF with several manufacturers tells CBP which HTS lines each one made
 * (SF40 under its own MF). Checked on the message itself, from the request body
 * the wizard and the public API send.
 */
import { describe, it, expect } from 'vitest';
import { createFilingSchema } from '../../schemas/filing.js';
import { validateFiling } from '../validation.js';
import { buildIsf } from '../../abi-engine/isf/builder.js';
import { mapFilingToIsfInput, type PlatformIsfFiling } from '../../abi-engine/isf/fromFiling.js';
import { mapFilingToCC } from '../customscity.js';

const party = (name: string, over = {}) => ({ name, address1: '1 Harbor Road', city: 'Ningbo', country: 'CN', ...over });
const LAPTOP = { htsCode: '847130', countryOfOrigin: 'CN' };
const SHIRT = { htsCode: '610910', countryOfOrigin: 'BD' };
const body = (over: Record<string, unknown> = {}) => ({
  filingType: 'ISF-10', importerName: 'Acme Imports', importerNumber: '12-3456789', consigneeName: 'Acme Imports', consigneeNumber: '12-3456789',
  consigneeAddress: party('Acme Imports'), buyer: party('Acme Buyer'), seller: party('Acme Seller'), shipToParty: party('Acme Dock'),
  consolidator: party('Pack Co'), containerStuffingLocation: party('Stuff Co'), manufacturer: [party('Laptop Maker'), party('Shirt Maker')],
  masterBol: 'MAEU1234567', scacCode: 'MAEU', bondType: 'continuous', foreignPortOfUnlading: '2709', commodities: [LAPTOP, SHIRT], containers: [], ...over,
});
const stored = (over?: Record<string, unknown>) => createFilingSchema.parse(body(over));

/** What CBP reads: each manufacturer with the HTS numbers under it. */
function perManufacturer(filing: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let current = '';
  for (const line of buildIsf(mapFilingToIsfInput(filing as PlatformIsfFiling, { action: 'A' }))) {
    if (line.startsWith('SF30')) current = line.slice(4, 7).trim() === 'MF' ? ['LAPTOP MAKER', 'SHIRT MAKER', 'THIRD MAKER'].find((n) => line.includes(n)) ?? '?' : '';
    if (line.startsWith('SF40') && current) (out[current] ??= []).push(/\d{6}/.exec(line.slice(4))![0]);
  }
  return out;
}
const problems = (filing: unknown) => validateFiling(filing).errors.filter((e) => e.code === 'MANUFACTURER_LINES');

describe('which manufacturer made each line', () => {
  it('files only the items each manufacturer lists', () => {
    const f = stored({ manufacturer: [party('Laptop Maker', { items: [LAPTOP] }), party('Shirt Maker', { items: [SHIRT] })] });
    expect(perManufacturer(f)).toEqual({ 'LAPTOP MAKER': ['847130'], 'SHIRT MAKER': ['610910'] });
    expect(problems(f)).toEqual([]);
  });

  it('reads the line\'s own manufacturer when the items were never stored (older filings)', () => {
    const f = stored({ commodities: [{ ...LAPTOP, manufacturerIndex: 0 }, { ...SHIRT, manufacturerIndex: 1 }] });
    expect(perManufacturer(f)).toEqual({ 'LAPTOP MAKER': ['847130'], 'SHIRT MAKER': ['610910'] });
    expect(problems(f)).toEqual([]);
  });

  it('allows two manufacturers to make the same HTS line', () => {
    const f = stored({ commodities: [SHIRT], manufacturer: [party('Laptop Maker', { items: [SHIRT] }), party('Shirt Maker', { items: [SHIRT] })] });
    expect(perManufacturer(f)).toEqual({ 'LAPTOP MAKER': ['610910'], 'SHIRT MAKER': ['610910'] });
  });

  it('files every line under a single manufacturer, as before', () => {
    const f = stored({ manufacturer: [party('Laptop Maker')] });
    expect(perManufacturer(f)).toEqual({ 'LAPTOP MAKER': ['847130', '610910'] });
    expect(problems(f)).toEqual([]);
  });

  it.each([
    ['no line says who made it', {}, 'commodities[0].manufacturerIndex', /Line 1 \(HTS 847130\): choose which manufacturer made it/],
    ['one line does not', { commodities: [{ ...LAPTOP, manufacturerIndex: 0 }, SHIRT] }, 'commodities[1].manufacturerIndex', /Line 2/],
    ['a line points at a manufacturer that is not there', { commodities: [{ ...LAPTOP, manufacturerIndex: 0 }, { ...SHIRT, manufacturerIndex: 5 }] }, 'commodities[1].manufacturerIndex', /Line 2/],
    ['a manufacturer has no line', { commodities: [{ ...LAPTOP, manufacturerIndex: 0 }, { ...SHIRT, manufacturerIndex: 0 }] }, 'manufacturer[1].items', /Shirt Maker has no HTS line/],
    ['an item is not on the ISF', { manufacturer: [party('Laptop Maker', { items: [LAPTOP, { htsCode: '950300', countryOfOrigin: 'CN' }] }), party('Shirt Maker', { items: [SHIRT] })] }, 'manufacturer[0].items[1]', /HTS 950300 .* not one of this ISF's lines/],
    ['an item has another origin than the line', { manufacturer: [party('Laptop Maker', { items: [LAPTOP] }), party('Shirt Maker', { items: [{ ...SHIRT, countryOfOrigin: 'CN' }] })] }, 'manufacturer[1].items[0]', /not one of this ISF's lines/],
    ['the items and the line disagree', { commodities: [{ ...LAPTOP, manufacturerIndex: 1 }, { ...SHIRT, manufacturerIndex: 1 }], manufacturer: [party('Laptop Maker', { items: [LAPTOP] }), party('Shirt Maker', { items: [SHIRT] })] }, 'manufacturer[0].items[0]', /another manufacturer/],
    ['one manufacturer lists only some of the lines', { manufacturer: [party('Laptop Maker', { items: [LAPTOP] })] }, 'commodities[1].manufacturerIndex', /Line 2/],
  ])('is not sent when %s', (_why, over, field, message) => {
    const f = stored(over);
    expect(problems(f)).toContainEqual(expect.objectContaining({ field, message: expect.stringMatching(message), severity: 'critical' }));
    expect(validateFiling(f).valid).toBe(false);
    expect(() => mapFilingToIsfInput(f as PlatformIsfFiling, { action: 'A' })).toThrow(message);
  });

  it('refuses an item without a valid HTS number', () => {
    expect(createFilingSchema.safeParse(body({ manufacturer: [party('Laptop Maker', { items: [{ htsCode: 'abc', countryOfOrigin: 'CN' }] })] })).success).toBe(false);
  });

  it('splits the lines the same way for an organization on the older connection', () => {
    const f = stored({ commodities: [{ ...LAPTOP, manufacturerIndex: 0 }, { ...SHIRT, manufacturerIndex: 1 }] });
    const sent = (mapFilingToCC(f) as unknown as { body: { shipments: { manufacturer: { items: Record<string, unknown>[] }[] }[] }[] }).body[0].shipments[0].manufacturer;
    expect(sent.map((m) => m.items.map((i) => i['commodityHTS-6Number']))).toEqual([['847130'], ['610910']]);
  });
});
