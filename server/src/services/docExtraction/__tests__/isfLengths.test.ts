import { describe, expect, it } from 'vitest';
import { fitToForm } from '../compare.js';
import { maxLengthFor, overLength, tooLongMessage } from '../isfLengths.js';
import type { FieldResult } from '../types.js';

describe('the ISF form\'s length limits', () => {
  it('knows the limit of each kind of field', () => {
    expect(maxLengthFor('seller.name')).toBe(35);
    expect(maxLengthFor('buyer.address1')).toBe(35);
    expect(maxLengthFor('consolidator.state')).toBe(4);
    expect(maxLengthFor('consigneeAddress.zip')).toBe(10);
    expect(maxLengthFor('additionalManufacturers[2].city')).toBe(35);
    expect(maxLengthFor('importerName')).toBe(35);
    expect(maxLengthFor('vesselName')).toBe(35);
    expect(maxLengthFor('voyageNumber')).toBe(20);
    expect(maxLengthFor('masterBol')).toBe(50);
    expect(maxLengthFor('commodities[4].description')).toBe(45);
    expect(maxLengthFor('isf5.bookingPartyName')).toBe(35);
    expect(maxLengthFor('isf5.bookingPartyStateOrProvince')).toBe(4);
  });

  it('sets none where the form takes a code, a date or a number', () => {
    for (const path of ['seller.country', 'commodities[0].htsCode', 'commodities[0].quantity', 'estimatedArrival', 'containers[0].number', 'foreignPortOfUnlading', 'isf5.bookingPartyCountry']) {
      expect(maxLengthFor(path)).toBeUndefined();
    }
  });

  it('measures a value against its field', () => {
    expect(overLength('seller.name', 'Acme Exports')).toBeNull();
    expect(overLength('seller.name', 'x'.repeat(35))).toBeNull();
    expect(overLength('seller.name', 'x'.repeat(36))).toEqual({ length: 36, max: 35 });
    expect(overLength('seller.state', 'Guangdong')).toEqual({ length: 9, max: 4 });
    expect(overLength('seller.country', 'x'.repeat(99))).toBeNull();
  });
});

describe('fitToForm: a value that is right and does not fit', () => {
  const long = 'Shenzhen Brightway Electronics Company Limited';
  const field = (over: Partial<FieldResult>): FieldResult => ({ path: 'seller.name', state: 'filled', value: long, candidates: [], ...over });

  it('is offered for shortening instead of filled, with the count', () => {
    const fitted = fitToForm(field({}));
    expect(fitted).toMatchObject({ state: 'check', reason: 'TOO_LONG', value: long, ruleMessage: '46 characters. The ISF takes 35.' });
    expect(tooLongMessage({ length: 46, max: 35 })).toBe('46 characters. The ISF takes 35.');
  });

  it('leaves a value that fits, and a field with no limit, as they were', () => {
    expect(fitToForm(field({ value: 'Acme Exports' })).state).toBe('filled');
    expect(fitToForm(field({ path: 'commodities[0].htsCode', value: '847130' })).state).toBe('filled');
  });

  it('does not touch a field that was not going to be filled', () => {
    const conflict = field({ state: 'conflict', value: undefined });
    const assumed = field({ state: 'check', reason: 'ROLE_ASSUMED' });
    const refused = field({ state: 'not_found', reason: 'RULE_FAILED', value: undefined });
    expect(fitToForm(conflict)).toBe(conflict);
    expect(fitToForm(assumed)).toBe(assumed);
    expect(fitToForm(refused)).toBe(refused);
  });
});
