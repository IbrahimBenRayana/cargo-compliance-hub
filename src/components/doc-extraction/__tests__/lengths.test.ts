/**
 * The ISF form's length limits are written down twice: on the server, which
 * decides whether a value read from a document may be Filled, and here, for
 * values the user types in the review. They must say the same thing.
 */
import { describe, expect, it } from 'vitest';
import { maxLengthFor } from '../../../../server/src/services/docExtraction/isfLengths';
import type { ExtractionField } from '@/types/extraction';
import { describeField, explain, missingText } from '../fields';

const PARTIES = ['seller', 'buyer', 'shipToParty', 'manufacturer', 'consolidator', 'containerStuffingLocation', 'consigneeAddress', 'additionalManufacturers[0]', 'additionalManufacturers[3]'];
const PARTS = ['name', 'address1', 'address2', 'city', 'state', 'zip', 'country'];
const PATHS = [
  'houseBol', 'masterBol', 'scacCode', 'houseBillScac', 'importerName', 'consigneeName', 'vesselName', 'voyageNumber',
  'foreignPortOfUnlading', 'estimatedDeparture', 'estimatedLading', 'estimatedArrival',
  ...PARTIES.flatMap((p) => PARTS.map((part) => `${p}.${part}`)),
  ...['bookingPartyName', 'bookingPartyAddress1', 'bookingPartyAddress2', 'bookingPartyCity', 'bookingPartyStateOrProvince', 'bookingPartyPostalCode', 'bookingPartyCountry'].map((k) => `isf5.${k}`),
  ...['description', 'htsCode', 'countryOfOrigin', 'quantity', 'quantityUOM', 'weight', 'weightUOM', 'manufacturerIndex'].map((k) => `commodities[2].${k}`),
  'containers[0].number',
];

describe('the form\'s length limits', () => {
  it.each(PATHS)('are the same on the server and in the review for %s', (path) => {
    expect(describeField(path).maxLength).toBe(maxLengthFor(path));
  });

  it('cover the fields that have one', () => {
    expect(PATHS.filter((p) => maxLengthFor(p) !== undefined).length).toBeGreaterThan(60);
  });
});

describe('a value the server found too long', () => {
  const field: ExtractionField = { path: 'seller.name', state: 'check', reason: 'TOO_LONG', ruleMessage: '46 characters. The ISF takes 35.', value: 'x'.repeat(46), candidates: [] };

  it('carries no standing note of its own: the row shows the live count while it is too long, and nothing once it fits', () => {
    expect(explain(field, [])).toBeNull();
  });

  it('is listed under what is still to enter as read, not as missing', () => {
    expect(missingText('TOO_LONG')).toBe('Read, but longer than the ISF takes. Shorten it in the table.');
  });
});
