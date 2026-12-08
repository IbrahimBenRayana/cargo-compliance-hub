import { describe, expect, it } from 'vitest';
import { applyExtraction, formValue } from '../extractionApply';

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

describe('a form that already holds values (an existing draft)', () => {
  const draft = () => ({
    ...blank(), houseBol: 'OLD123', vesselName: 'Northsea Pioneer',
    seller: { ...party(), name: 'Acme Exports Ltd' },
    commodities: [{ ...commodity(), htsCode: '847130', quantity: '100', quantityUOM: 'CTN' } as Record<string, unknown>],
    containers: [{ number: 'CSQU3054383', type: 'CN' }],
  });

  it('says what the form holds at a path, and nothing for a field that is free to take a value', () => {
    expect(formValue(draft(), 'houseBol')).toBe('OLD123');
    expect(formValue(draft(), 'seller.name')).toBe('Acme Exports Ltd');
    expect(formValue(draft(), 'commodities[0].htsCode')).toBe('847130');
    expect(formValue(draft(), 'seller.city')).toBe('');
    expect(formValue(draft(), 'commodities[3].htsCode')).toBe('');
    expect(formValue(draft(), 'notAField')).toBe('');
  });

  it('treats a pre-selected unit as free only while its number is empty', () => {
    expect(formValue(blank(), 'commodities[0].quantityUOM')).toBe('');
    expect(formValue(blank(), 'commodities[0].weightUOM')).toBe('');
    expect(formValue(draft(), 'commodities[0].quantityUOM')).toBe('CTN');
    expect(formValue(draft(), 'commodities[0].weightUOM')).toBe('');
  });

  it('reports a container as on the form only when that number is there', () => {
    expect(formValue(draft(), 'containers[4].number', 'csqu3054383')).toBe('CSQU3054383');
    expect(formValue(draft(), 'containers[0].number', 'MSKU1234565')).toBe('');
  });

  it('keeps a different value unless told to replace it, and replaces it when told', () => {
    const values = [{ path: 'houseBol', value: 'TOC17336569' }, { path: 'seller.name', value: 'Acme Exports', replace: true }];
    const { form, applied, kept } = applyExtraction(draft(), values, make);
    expect(form.houseBol).toBe('OLD123');
    expect(form.seller.name).toBe('Acme Exports');
    expect(kept).toEqual(['houseBol']);
    expect(applied).toEqual(['seller.name']);
  });

  it('does not let a unit ride in over a quantity the user kept', () => {
    const { form, kept } = applyExtraction(draft(), accept({ 'commodities[0].quantity': '500', 'commodities[0].quantityUOM': 'PCS' }), make);
    expect(form.commodities[0]).toMatchObject({ quantity: '100', quantityUOM: 'CTN' });
    expect(kept).toEqual(['commodities[0].quantity', 'commodities[0].quantityUOM']);
  });

  it('still takes the unit with its number on an empty line', () => {
    const { form, kept } = applyExtraction(blank(), accept({ 'commodities[0].quantity': '500', 'commodities[0].quantityUOM': 'PCS' }), make);
    expect(form.commodities[0]).toMatchObject({ quantity: '500', quantityUOM: 'PCS' });
    expect(kept).toEqual([]);
  });

  it('never sets a tax identifier or bond field, even when told to replace', () => {
    const { form } = applyExtraction(draft(), [{ path: 'importerNumber', value: '12-3456789', replace: true }], make);
    expect(form.importerNumber).toBe('');
  });
});
