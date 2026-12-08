import { describe, expect, it } from 'vitest';
import type { ExtractionCandidate, ExtractionField } from '@/types/extraction';
import { byFieldRank, describeField, explain } from '../fields';
import { acceptedValues, alreadyOnForm, canApply, choose, counts, decisions, differsFromForm, edit, initialRows, reviewable, toggle, tooLong } from '../reviewState';

const candidate = (value: string, documentId = 'inv', label = 'Seller'): ExtractionCandidate => ({ value, asPrinted: value, source: { documentId, page: 1, label, boxes: [[0.1, 0.1, 0.4, 0.12]] } });
const field = (path: string, state: ExtractionField['state'], values: string[] = [], over: Partial<ExtractionField> = {}): ExtractionField => ({
  path, state, value: state === 'filled' || state === 'check' ? values[0] : undefined, candidates: values.map((v) => candidate(v)), ...over,
});

const FIELDS: ExtractionField[] = [
  field('houseBol', 'filled', ['TOC17336569']),
  field('seller.name', 'check', ['Acme Exports'], { reason: 'ROLE_ASSUMED' }),
  field('buyer.name', 'conflict', ['Buyer Imports Inc.', 'Buyer Imports Incorporated']),
  field('commodities[0].htsCode', 'not_found', ['9999.99'], { reason: 'RULE_FAILED', ruleMessage: 'This is not an HS code.' }),
  field('consolidator.name', 'not_found', [], { reason: 'NOT_LOCATED' }),
  field('manufacturer.name', 'check', ['Shenzhen Brightway Electronics Company Limited'], { reason: 'TOO_LONG', ruleMessage: '46 characters. The ISF takes 35.' }),
];
const rows = () => initialRows({ fields: FIELDS });

describe('what starts ticked', () => {
  it('ticks only values the server marked Filled', () => {
    const r = rows();
    expect(r.houseBol).toMatchObject({ checked: true, value: 'TOC17336569', edited: false });
    expect(r['seller.name']).toMatchObject({ checked: false, value: 'Acme Exports' });
  });

  it('chooses nothing in a conflict', () => {
    expect(rows()['buyer.name']).toMatchObject({ checked: false, value: '', chosen: null });
  });

  it('shows a refused value as a row with nothing in it, and leaves fields with nothing printed to the missing list', () => {
    expect(rows()['commodities[0].htsCode']).toMatchObject({ checked: false, value: '' });
    expect(rows()['consolidator.name']).toBeUndefined();
    expect(reviewable(FIELDS)).toHaveLength(5);
  });

  it('does not tick a Filled value that is longer than the form takes', () => {
    expect(tooLong('manufacturer.name', 'Shenzhen Brightway Electronics Company Limited')).toEqual({ length: 46, max: 35 });
    expect(rows()['manufacturer.name']).toMatchObject({ checked: false, value: 'Shenzhen Brightway Electronics Company Limited' });
  });
});

describe('what the user can do', () => {
  it('ticks and unticks a row that has a usable value', () => {
    let r = toggle(rows(), 'seller.name', true);
    expect(r['seller.name'].checked).toBe(true);
    r = toggle(r, 'houseBol', false);
    expect(r.houseBol.checked).toBe(false);
  });

  it('will not tick an empty row or one that is too long', () => {
    expect(toggle(rows(), 'buyer.name', true)['buyer.name'].checked).toBe(false);
    expect(toggle(rows(), 'manufacturer.name', true)['manufacturer.name'].checked).toBe(false);
    expect(canApply(rows()['manufacturer.name'])).toBe(false);
  });

  it('ticks a row when a side of a conflict is chosen', () => {
    const r = choose(rows(), FIELDS[2], 1);
    expect(r['buyer.name']).toMatchObject({ checked: true, value: 'Buyer Imports Incorporated', chosen: 1, edited: false });
  });

  it('treats typing as a decision to use the value, once it fits', () => {
    let r = edit(rows(), 'manufacturer.name', 'Shenzhen Brightway Electronics Co');
    expect(r['manufacturer.name']).toMatchObject({ checked: true, edited: true, chosen: null });
    r = edit(r, 'manufacturer.name', '');
    expect(r['manufacturer.name'].checked).toBe(false);
  });
});

describe('what Apply hands on', () => {
  it('passes only ticked rows to the form', () => {
    const r = choose(rows(), FIELDS[2], 0);
    expect(acceptedValues(r)).toEqual([{ path: 'houseBol', value: 'TOC17336569' }, { path: 'buyer.name', value: 'Buyer Imports Inc.' }]);
  });

  it('records for each field whether it was used, changed or left, and never its value', () => {
    let r = edit(rows(), 'seller.name', 'Acme Exports Ltd');
    r = toggle(r, 'houseBol', true);
    const d = decisions(r);
    expect(d).toContainEqual({ path: 'houseBol', action: 'accepted' });
    expect(d).toContainEqual({ path: 'seller.name', action: 'edited' });
    expect(d).toContainEqual({ path: 'buyer.name', action: 'rejected' });
    expect(JSON.stringify(d)).not.toContain('Acme');
  });

  it('counts each state', () => {
    expect(counts({ fields: FIELDS }, rows())).toEqual({ ticked: 1, keptOnForm: 0, filled: 1, check: 1, tooLong: 1, conflict: 1, notFound: 1 });
  });
});

describe('counting what is too long', () => {
  const long = 'Shenzhen Brightway Electronics Company Limited';
  const read = { fields: [
    field('manufacturer.name', 'check', [long], { reason: 'TOO_LONG' }),
    field('containerStuffingLocation.name', 'check', [long], { reason: 'ROLE_ASSUMED' }),
    field('seller.name', 'check', ['Acme Exports'], { reason: 'ROLE_ASSUMED' }),
  ] };

  it('counts every row that is over the limit as it stands, whatever else is true of it, and each row once', () => {
    expect(counts(read, initialRows(read))).toMatchObject({ tooLong: 2, check: 1 });
  });

  it('stops counting a row once it has been shortened', () => {
    const rows = edit(initialRows(read), 'manufacturer.name', 'Shenzhen Brightway Electronics Co');
    expect(counts(read, rows)).toMatchObject({ tooLong: 1, check: 1 });
  });
});

describe('naming and explaining a field', () => {
  it('names fields as the wizard does and groups them by its steps', () => {
    expect(describeField('houseBol')).toMatchObject({ group: 'Filing info', label: 'House Bill of Lading' });
    expect(describeField('seller.address1')).toMatchObject({ group: 'Trade parties', section: 'Seller', label: 'Address Line 1', maxLength: 35 });
    expect(describeField('additionalManufacturers[0].name')).toMatchObject({ section: 'Manufacturer / Supplier 2', label: 'Company / Name' });
    expect(describeField('commodities[2].htsCode')).toMatchObject({ group: 'Cargo', section: 'Line 3', label: 'HTS Code' });
    expect(describeField('containers[1].number')).toMatchObject({ group: 'Cargo', section: 'Containers', label: 'Container 2' });
    expect(describeField('consigneeAddress.zip')).toMatchObject({ group: 'IOR and consignee', label: 'Postal Code' });
    expect(describeField('isf5.bookingPartyName')).toMatchObject({ group: 'Booking party', label: 'Booking Party Name' });
    expect(describeField('consigneeName').maxLength).toBe(35);
    expect(describeField('vesselName').maxLength).toBe(35);
    expect(describeField('isf5.bookingPartyStateOrProvince').maxLength).toBe(4);
  });

  it('orders the fields of a group as the wizard does, not alphabetically', () => {
    const sorted = (paths: string[]) => [...paths].sort(byFieldRank);
    expect(sorted(['houseBol', 'scacCode', 'masterBol'])).toEqual(['masterBol', 'houseBol', 'scacCode']);
    expect(sorted(['seller.zip', 'seller.address1', 'consolidator.name', 'buyer.name', 'seller.name', 'additionalManufacturers[0].name', 'manufacturer.name', 'seller.country'])).toEqual([
      'buyer.name', 'seller.name', 'seller.address1', 'seller.zip', 'seller.country', 'manufacturer.name', 'additionalManufacturers[0].name', 'consolidator.name',
    ]);
    expect(sorted(['containers[0].number', 'commodities[1].htsCode', 'commodities[0].weight', 'commodities[0].htsCode', 'commodities[0].description'])).toEqual([
      'commodities[0].description', 'commodities[0].htsCode', 'commodities[0].weight', 'commodities[1].htsCode', 'containers[0].number',
    ]);
    expect(sorted(['estimatedArrival', 'voyageNumber', 'estimatedDeparture', 'vesselName'])).toEqual(['vesselName', 'voyageNumber', 'estimatedDeparture', 'estimatedArrival']);
  });

  const docs = [{ id: 'inv', fileName: 'invoice.pdf', pages: 1, type: 'commercial_invoice' as const }, { id: 'bol', fileName: 'bill.pdf', pages: 1, type: 'bill_of_lading_house' as const }];

  it('says what the document calls an assumed value', () => {
    const f = field('seller.name', 'check', ['Acme Exports'], { reason: 'ROLE_ASSUMED', candidates: [candidate('Acme Exports', 'bol', 'Shipper')] });
    expect(explain(f, docs)).toBe('Printed as "Shipper" on the house bill of lading. Tick it if it is right.');
  });

  it('warns that an on-board date means the cargo is already laden', () => {
    const f = field('estimatedLading', 'check', ['2026-12-14'], { reason: 'ROLE_ASSUMED', candidates: [candidate('2026-12-14', 'bol', 'Shipped on Board Date')] });
    expect(explain(f, docs)).toContain('already on board');
  });

  it('uses the validator\'s own message for a refused value, and says nothing for a filled one', () => {
    expect(explain(FIELDS[3], docs)).toBe('This is not an HS code.');
    expect(explain(FIELDS[2], docs)).toBe('The documents disagree. Choose one, or type the value.');
    expect(explain(FIELDS[0], docs)).toBeNull();
  });
});

describe('a form that already holds values', () => {
  const onForm = (held: Record<string, string>) => (path: string) => held[path] ?? '';
  const read = { fields: [
    { path: 'houseBol', state: 'filled' as const, value: 'TOC17336569', candidates: [] },
    { path: 'vesselName', state: 'filled' as const, value: 'NORTHSEA PIONEER', candidates: [] },
    { path: 'scacCode', state: 'filled' as const, value: 'MAEU', candidates: [] },
  ] };

  it('leaves a row unticked when the form holds something different, and ticks the rest as usual', () => {
    const rows = initialRows(read, onForm({ houseBol: 'OLD123', vesselName: 'Northsea Pioneer' }));
    expect(rows.houseBol).toMatchObject({ checked: false, onForm: 'OLD123' });
    expect(differsFromForm(rows.houseBol)).toBe(true);
    expect(rows.vesselName.checked).toBe(true);
    expect(alreadyOnForm(rows.vesselName)).toBe(true);
    expect(rows.scacCode).toMatchObject({ checked: true, onForm: '' });
    expect(counts(read, rows).keptOnForm).toBe(1);
  });

  it('ticks a value the form already holds, even one that would otherwise wait for the user', () => {
    const rows = initialRows({ fields: [field('seller.name', 'check', ['Acme Exports'], { reason: 'ROLE_ASSUMED' })] }, onForm({ 'seller.name': 'ACME EXPORTS' }));
    expect(rows['seller.name'].checked).toBe(true);
    expect(decisions(rows)).toEqual([{ path: 'seller.name', action: 'accepted' }]);
  });

  it('hands on only what was ticked, and marks a ticked difference as a replacement', () => {
    const rows = toggle(initialRows(read, onForm({ houseBol: 'OLD123' })), 'houseBol', true);
    expect(acceptedValues(rows)).toEqual([
      { path: 'houseBol', value: 'TOC17336569', replace: true },
      { path: 'vesselName', value: 'NORTHSEA PIONEER' },
      { path: 'scacCode', value: 'MAEU' },
    ]);
    expect(counts(read, rows).keptOnForm).toBe(0);
  });

  it('stops being a difference when the value is typed to match the form', () => {
    const rows = edit(initialRows(read, onForm({ houseBol: 'OLD123' })), 'houseBol', 'old123');
    expect(differsFromForm(rows.houseBol)).toBe(false);
    expect(acceptedValues(rows).find((v) => v.path === 'houseBol')).toEqual({ path: 'houseBol', value: 'old123' });
  });
});

describe('a party or a cargo line is not mixed with a different one on the form', () => {
  const onForm = (held: Record<string, string>) => (path: string) => held[path] ?? '';
  const filled = (path: string, value: string) => field(path, 'filled', [value]);
  const read = { fields: [
    filled('seller.name', 'Monterrey Sierra Lighting'), filled('seller.city', 'Apodaca'), filled('seller.state', 'NL'), filled('seller.zip', '66600'),
    filled('buyer.name', 'Bluewater Electronics'), filled('buyer.zip', '08837'),
    filled('consigneeName', 'Bluewater Electronics'), filled('consigneeAddress.city', 'Edison'),
    filled('commodities[0].htsCode', '940540'), filled('commodities[0].quantity', '120'),
    filled('commodities[1].htsCode', '853950'), filled('commodities[1].quantity', '40'),
    filled('vesselName', 'EVER GIVEN'),
  ] };

  it('leaves the empty parts unticked when the party on the form is a different one', () => {
    const rows = initialRows(read, onForm({ 'seller.name': 'Global Trade Ltd.', 'seller.city': 'Hong Kong' }));
    expect(rows['seller.state']).toMatchObject({ checked: false, heldBack: true });
    expect(rows['seller.zip']).toMatchObject({ checked: false, heldBack: true });
    // Other parties, and fields that belong to no group, are unaffected.
    expect(rows['buyer.zip']).toMatchObject({ checked: true, heldBack: false });
    expect(rows.vesselName.checked).toBe(true);
  });

  it('still ticks the parts that match when the rest of the party matches too', () => {
    const rows = initialRows(read, onForm({ 'seller.name': 'monterrey sierra lighting' }));
    expect(rows['seller.state'].checked).toBe(true);
    expect(rows['seller.name'].checked).toBe(true);
  });

  it('treats the consignee\'s name and address as one party', () => {
    const rows = initialRows(read, onForm({ consigneeName: 'US Imports Warehouse' }));
    expect(rows['consigneeAddress.city']).toMatchObject({ checked: false, heldBack: true });
  });

  it('does not put a document\'s quantity on a line that holds a different product', () => {
    const rows = initialRows(read, onForm({ 'commodities[0].htsCode': '847130' }));
    expect(rows['commodities[0].quantity']).toMatchObject({ checked: false, heldBack: true });
    expect(rows['commodities[1].quantity'].checked).toBe(true);
  });

  it('lets the user tick a held-back value: it is their call', () => {
    const rows = toggle(initialRows(read, onForm({ 'seller.name': 'Global Trade Ltd.' })), 'seller.zip', true);
    expect(acceptedValues(rows)).toContainEqual({ path: 'seller.zip', value: '66600' });
  });
});
