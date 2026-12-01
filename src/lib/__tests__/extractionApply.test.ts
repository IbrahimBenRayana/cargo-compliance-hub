import { describe, expect, it } from 'vitest';
import { applyExtraction } from '../extractionApply';

const party = () => ({ name: '', address1: '', address2: '', city: '', state: '', zip: '', country: '' });
const commodity = (): Record<string, unknown> => ({ htsCode: '', description: '', countryOfOrigin: '', quantity: '', quantityUOM: 'PKG', weight: '', weightUOM: 'K' });
const container = () => ({ number: '', type: 'CN' });
const make = { party, commodity, container };

const blank = () => ({
  filingType: 'ISF-10' as const, masterBol: '', houseBol: '', billType: 'HOUSE' as 'HOUSE' | 'REGULAR', scacCode: '', vesselName: '',
  estimatedDeparture: '', importerName: '', importerNumber: '', consigneeName: '',
  seller: party(), buyer: party(), manufacturer: party(), consigneeAddress: party(), additionalManufacturers: [] as ReturnType<typeof party>[],
  commodities: [commodity()], containers: [container()], isf5: { bookingPartyName: '', bookingPartyCity: '' } as Record<string, string>,
});
const accept = (values: Record<string, string>) => Object.entries(values).map(([path, value]) => ({ path, value }));

describe('applyExtraction', () => {
  it('puts simple values, party parts and dates where the wizard keeps them', () => {
    const { form, applied, kept } = applyExtraction(blank(), accept({
      houseBol: 'TOC17336569', masterBol: 'MAEU240817365', scacCode: 'MAEU', vesselName: 'NORTHSEA PIONEER', estimatedDeparture: '2026-12-14',
      consigneeName: 'Buyer Imports Inc.', 'consigneeAddress.city': 'Edison', 'seller.name': 'Acme Exports', 'seller.country': 'CN',
    }), make);
    expect(form).toMatchObject({
      houseBol: 'TOC17336569', masterBol: 'MAEU240817365', scacCode: 'MAEU', vesselName: 'NORTHSEA PIONEER', estimatedDeparture: '2026-12-14',
      consigneeName: 'Buyer Imports Inc.', consigneeAddress: { city: 'Edison' }, seller: { name: 'Acme Exports', country: 'CN', city: '' },
    });
    expect(applied).toHaveLength(9);
    expect(kept).toEqual([]);
  });

  it('does not change the form it was given', () => {
    const before = blank();
    applyExtraction(before, accept({ 'seller.name': 'Acme', 'commodities[0].htsCode': '847130', 'containers[0].number': 'CSQU3054383' }), make);
    expect(before).toEqual(blank());
  });

  it('fills the first cargo line in place and adds the lines after it', () => {
    const { form } = applyExtraction(blank(), accept({
      'commodities[0].htsCode': '847130', 'commodities[0].countryOfOrigin': 'CN', 'commodities[0].quantity': '120', 'commodities[0].quantityUOM': 'CTN',
      'commodities[2].htsCode': '610910', 'commodities[2].weight': '640.5',
    }), make);
    expect(form.commodities).toHaveLength(3);
    expect(form.commodities[0]).toMatchObject({ htsCode: '847130', countryOfOrigin: 'CN', quantity: '120', quantityUOM: 'CTN', weightUOM: 'K' });
    expect(form.commodities[1]).toEqual(commodity());
    expect(form.commodities[2]).toMatchObject({ htsCode: '610910', weight: '640.5' });
  });

  it('adds further manufacturers and ties lines to them by number', () => {
    const { form } = applyExtraction(blank(), accept({
      'manufacturer.name': 'First Maker', 'additionalManufacturers[0].name': 'Second Maker', 'additionalManufacturers[0].country': 'BD', 'commodities[0].manufacturerIndex': '1',
    }), make);
    expect(form.manufacturer.name).toBe('First Maker');
    expect(form.additionalManufacturers).toEqual([{ ...party(), name: 'Second Maker', country: 'BD' }]);
    expect(form.commodities[0].manufacturerIndex).toBe(1);
  });

  it('uses the empty container row first, then adds rows, and never lists a container twice', () => {
    const { form } = applyExtraction(blank(), accept({ 'containers[0].number': 'CSQU3054383', 'containers[1].number': 'MSKU1234565', 'containers[2].number': 'csqu3054383' }), make);
    expect(form.containers).toEqual([{ number: 'CSQU3054383', type: 'CN' }, { number: 'MSKU1234565', type: 'CN' }]);
  });

  it('sets the bill type from the bills that were applied', () => {
    expect(applyExtraction(blank(), accept({ masterBol: 'MAEU240817365' }), make).form.billType).toBe('REGULAR');
    expect(applyExtraction(blank(), accept({ masterBol: 'MAEU240817365', houseBol: 'TOC17336569' }), make).form.billType).toBe('HOUSE');
    expect(applyExtraction({ ...blank(), houseBol: 'EXISTING1' }, accept({ masterBol: 'MAEU240817365' }), make).form.billType).toBe('HOUSE');
  });

  it('never overwrites a different value that is already on the form, and says which it left', () => {
    const typed = { ...blank(), vesselName: 'TYPED BY HAND', seller: { ...party(), name: 'My Seller' } };
    const { form, applied, kept } = applyExtraction(typed, accept({ vesselName: 'NORTHSEA PIONEER', 'seller.name': 'Acme Exports', 'seller.city': 'Shenzhen' }), make);
    expect(form.vesselName).toBe('TYPED BY HAND');
    expect(form.seller).toMatchObject({ name: 'My Seller', city: 'Shenzhen' });
    expect(kept.sort()).toEqual(['seller.name', 'vesselName']);
    expect(applied).toEqual(['seller.city']);
  });

  it('treats the same value in different case as already there, not as a clash', () => {
    const { applied, kept } = applyExtraction({ ...blank(), vesselName: 'northsea pioneer' }, accept({ vesselName: 'NORTHSEA PIONEER' }), make);
    expect(kept).toEqual([]);
    expect(applied).toEqual(['vesselName']);
  });

  it('takes the document\'s unit over the unit the form pre-selects', () => {
    const { form, kept } = applyExtraction(blank(), accept({ 'commodities[0].quantityUOM': 'CTN', 'commodities[0].weightUOM': 'L' }), make);
    expect(form.commodities[0]).toMatchObject({ quantityUOM: 'CTN', weightUOM: 'L' });
    expect(kept).toEqual([]);
  });

  it('fills ISF-5 booking party fields', () => {
    const { form } = applyExtraction(blank(), accept({ 'isf5.bookingPartyName': 'Acme Exports', 'isf5.bookingPartyCity': 'Shenzhen' }), make);
    expect(form.isf5).toEqual({ bookingPartyName: 'Acme Exports', bookingPartyCity: 'Shenzhen' });
  });

  it('ignores a path that is not a field of the form, and the fields it must never set', () => {
    const { form, applied } = applyExtraction(blank(), accept({ 'nope.deep.path': 'x', unknownField: 'x', importerNumber: '12-3456789', filingType: 'ISF-5', '__proto__.polluted': 'x' }), make);
    expect(applied).toEqual([]);
    expect(form).toEqual(blank());
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
