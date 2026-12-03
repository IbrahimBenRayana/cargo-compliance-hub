/**
 * The gates, end to end on hand-built pages: verify → map → compare, with the
 * reader's reply written out by hand. No model is called. Each test is one way
 * a value could end up silently wrong, and shows that it does not.
 */
import { describe, expect, it } from 'vitest';
import { validateFiling } from '../../validation.js';
import { compareDocuments } from '../compare.js';
import type { DocumentRead, PartyFact, ScalarFact } from '../facts.js';
import type { IngestedDocument } from '../ingest.js';
import { containerCheckDigit } from '../iso6346.js';
import { billKind, mapDocument } from '../mapIsf.js';
import type { FieldResult, FilingType } from '../types.js';
import { verifyDocument } from '../verify.js';

type Line = [text: string, left: number, top: number];

function page(id: string, lines: Line[]): IngestedDocument {
  return {
    id, fileName: `${id}.pdf`, mime: 'application/pdf',
    pages: [{
      number: 1, textSource: 'text_layer', image: Buffer.alloc(0), imageMime: 'image/png', imageWidth: 1275, imageHeight: 1650,
      lines: lines.map(([text, left, top], i) => ({ id: `p1.l${i + 1}`, text, box: [left, top, left + text.length * 0.007, top + 0.011] })),
    }],
  };
}

const scalar = (field: ScalarField, label: string | null, labelLine: number | null, value: string, ...valueLines: number[]): ScalarFact => ({
  field, label, labelLine: labelLine ? `p1.l${labelLine}` : null, value, valueLines: valueLines.map((n) => `p1.l${n}`),
});
type ScalarField = ScalarFact['field'];
const party = (label: string | null, labelLine: number | null, block: number[], parts: Partial<Omit<PartyFact, 'label' | 'labelLine' | 'blockLines'>>): PartyFact => ({
  label, labelLine: labelLine ? `p1.l${labelLine}` : null, blockLines: block.map((n) => `p1.l${n}`),
  name: null, address1: null, address2: null, city: null, state: null, postalCode: null, country: null, ...parts,
});
const read = (over: Partial<DocumentRead>): DocumentRead => ({
  documentType: 'bill_of_lading', scalars: [], parties: [], columns: [], containers: [], anomalyLines: [], dropped: 0, ...over,
});

const HOUSE_LINES: Line[] = [
  ['House Bill of Lading', 0.4, 0.05],                                              // 1
  ['Shipper', 0.07, 0.10], ['Consignee', 0.51, 0.10],                                // 2 3
  ['Acme Exports Co., Ltd.', 0.07, 0.115], ['Buyer Imports Inc.', 0.51, 0.115],      // 4 5
  ['12 Harbour Road', 0.07, 0.13], ['455 Commerce Drive', 0.51, 0.13],               // 6 7
  ['Shenzhen, Guangdong 518103', 0.07, 0.145], ['Edison, NJ 08837', 0.51, 0.145],    // 8 9
  ['China', 0.07, 0.16], ['USA', 0.51, 0.16],                                        // 10 11
  ['Notify Party', 0.07, 0.20],                                                      // 12
  ['Agent Logistics LLC', 0.07, 0.215], ['1 Port Street', 0.07, 0.23],               // 13 14
  ['Elizabeth, NJ 07201', 0.07, 0.245], ['USA', 0.07, 0.26],                         // 15 16
  ['B/L No.', 0.07, 0.30], ['Master B/L No.', 0.36, 0.30], ['Port of Discharge', 0.66, 0.30], // 17 18 19
  ['TOC17336569', 0.07, 0.315], ['MAEU240817365', 0.36, 0.315], ['Tacoma, WA', 0.66, 0.315],  // 20 21 22
  ['Sailing Date', 0.07, 0.35], ['Shipped on Board Date', 0.36, 0.35], ['ETA', 0.66, 0.35],   // 23 24 25
  ['14 DEC 2026', 0.07, 0.365], ['04/12/2026', 0.36, 0.365], ['2027-01-20', 0.66, 0.365],     // 26 27 28
  ['Container No.', 0.07, 0.42], ['Description of Goods', 0.42, 0.42],                         // 29 30
  ['CSQU3054383', 0.07, 0.435], ['Laptop computer 14 inch', 0.42, 0.435],                      // 31 32
];

const CONSIGNEE = party('Consignee', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', city: 'Edison', state: 'NJ', postalCode: '08837', country: 'USA' });
const SHIPPER = party('Shipper', 2, [4, 6, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
const NOTIFY = party('Notify Party', 12, [13, 14, 15, 16], { name: 'Agent Logistics LLC', address1: '1 Port Street', city: 'Elizabeth', state: 'NJ', postalCode: '07201', country: 'USA' });

const houseRead = (over: Partial<DocumentRead> = {}): DocumentRead => read({
  scalars: [
    scalar('document_title', null, null, 'House Bill of Lading', 1),
    scalar('bill_number', 'B/L No.', 17, 'TOC17336569', 20),
    scalar('master_bill_reference', 'Master B/L No.', 18, 'MAEU240817365', 21),
    scalar('port_of_discharge', 'Port of Discharge', 19, 'Tacoma, WA', 22),
    scalar('etd', 'Sailing Date', 23, '14 DEC 2026', 26),
    scalar('on_board_date', 'Shipped on Board Date', 24, '04/12/2026', 27),
    scalar('eta', 'ETA', 25, '2027-01-20', 28),
  ],
  parties: [SHIPPER, CONSIGNEE, NOTIFY],
  containers: [{ value: 'CSQU3054383', line: 'p1.l31', label: 'Container No.', labelLine: 'p1.l29' }],
  ...over,
});

const INVOICE_LINES: Line[] = [
  ['Commercial Invoice', 0.4, 0.05],                                                 // 1
  ['Seller', 0.07, 0.10], ['Buyer', 0.51, 0.10],                                     // 2 3
  ['Acme Exports Co., Ltd.', 0.07, 0.115], ['Buyer Imports Inc.', 0.51, 0.115],      // 4 5
  ['12 Harbour Road', 0.07, 0.13], ['455 Commerce Drive', 0.51, 0.13],               // 6 7
  ['Shenzhen, Guangdong 518103', 0.07, 0.145], ['Edison, NJ 08837', 0.51, 0.145],    // 8 9
  ['China', 0.07, 0.16], ['USA', 0.51, 0.16],                                        // 10 11
  ['Description', 0.07, 0.30], ['HS Code', 0.40, 0.30], ['Country of', 0.55, 0.30], ['Quantity', 0.70, 0.30], ['Unit', 0.80, 0.30], // 12-16
  ['Origin', 0.55, 0.312],                                                           // 17
  ['Laptop computer 14 inch', 0.07, 0.33], ['8471.30.1000', 0.40, 0.33], ['Republic of', 0.55, 0.33], ['120', 0.70, 0.33], ['CTNS', 0.80, 0.33], // 18-22
  ['Korea', 0.55, 0.342],                                                            // 23
];
const SELLER = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
const BUYER = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', city: 'Edison', state: 'NJ', postalCode: '08837', country: 'USA' });
const invoiceRead = (over: Partial<DocumentRead> = {}): DocumentRead => read({
  documentType: 'commercial_invoice',
  parties: [SELLER, BUYER],
  columns: [
    { field: 'description', label: 'Description', line: 'p1.l12' }, { field: 'hs_code', label: 'HS Code', line: 'p1.l13' },
    { field: 'country_of_origin', label: 'Country of Origin', line: 'p1.l17' }, { field: 'quantity', label: 'Quantity', line: 'p1.l15' },
    { field: 'unit', label: 'Unit', line: 'p1.l16' },
  ],
  ...over,
});

interface Input { doc: IngestedDocument; read: DocumentRead }
function run(inputs: Input[], filingType: FilingType = 'ISF-10') {
  const compared = compareDocuments(inputs.map((i) => mapDocument(verifyDocument(i.doc, i.read), filingType)), filingType);
  const field = (path: string): FieldResult | undefined => compared.fields.find((f) => f.path === path);
  return { ...compared, field };
}
const house = (over: Partial<DocumentRead> = {}, lines = HOUSE_LINES): Input => ({ doc: page('house', lines), read: houseRead(over) });
const invoice = (over: Partial<DocumentRead> = {}, lines = INVOICE_LINES): Input => ({ doc: page('invoice', lines), read: invoiceRead(over) });

describe('a house bill read correctly', () => {
  const r = run([house()]);

  it('fills what the bill states under a label that means the field', () => {
    expect(r.field('houseBol')).toMatchObject({ state: 'filled', value: 'TOC17336569' });
    expect(r.field('masterBol')).toMatchObject({ state: 'filled', value: 'MAEU240817365' });
    expect(r.field('scacCode')).toMatchObject({ state: 'filled', value: 'MAEU' });
    expect(r.field('consigneeName')).toMatchObject({ state: 'filled', value: 'Buyer Imports Inc.' });
    expect(r.field('consigneeAddress.zip')).toMatchObject({ state: 'filled', value: '08837' });
    expect(r.field('consigneeAddress.country')).toMatchObject({ state: 'filled', value: 'US' });
    expect(r.field('estimatedDeparture')).toMatchObject({ state: 'filled', value: '2026-12-14' });
    expect(r.field('estimatedArrival')).toMatchObject({ state: 'filled', value: '2027-01-20' });
    expect(r.field('containers[0].number')).toMatchObject({ state: 'filled', value: 'CSQU3054383' });
  });

  it('gives every filled value its source: document, page, label and box', () => {
    const source = r.field('houseBol')!.candidates[0].source;
    expect(source).toMatchObject({ documentId: 'house', page: 1, label: 'B/L No.' });
    expect(source.boxes).toHaveLength(1);
    expect(r.field('houseBol')!.candidates[0].asPrinted).toBe('TOC17336569');
  });

  it('only offers what it would be assuming', () => {
    // The shipper is usually the seller; the bill does not say so.
    expect(r.field('seller.name')).toMatchObject({ state: 'check', reason: 'ROLE_ASSUMED', value: 'Acme Exports Co., Ltd.' });
    // The port of discharge is not always the first US port of arrival.
    expect(r.field('foreignPortOfUnlading')).toMatchObject({ state: 'check', value: '3002' });
    // Consignee and notify party are both offered as the ship-to party; neither is chosen.
    expect(r.field('shipToParty.name')!.state).toBe('check');
    expect(r.field('shipToParty.name')!.candidates.map((c) => c.value)).toEqual(['Buyer Imports Inc.', 'Agent Logistics LLC']);
  });

  it('offers both readings of a date that reads two ways, and never fills an on-board date', () => {
    const lading = r.field('estimatedLading')!;
    expect(lading.state).toBe('check');
    expect(lading.candidates.map((c) => c.value)).toEqual(['2026-12-04', '2026-04-12']);
  });

  it('decides house or master from the page', () => {
    expect(billKind(verifyDocument(house().doc, house().read))).toBe('house');
  });
});

describe('G1 located', () => {
  it('does not offer a value that is not on the cited line', () => {
    const r = run([house({ scalars: [scalar('bill_number', 'B/L No.', 17, 'TOC99999999', 20), scalar('master_bill_reference', 'Master B/L No.', 18, 'MAEU240817365', 21)] })]);
    expect(r.field('houseBol')).toMatchObject({ state: 'not_found', reason: 'NOT_LOCATED' });
  });

  it('does not offer a party part that is not in its block', () => {
    const r = run([house({ parties: [party('Consignee', 3, [5, 7, 9, 11], { name: 'Harbor Phantom Trading LLC', address1: '455 Commerce Drive', city: 'Edison', country: 'USA' })] })]);
    expect(r.field('consigneeName')?.state ?? 'not_found').toBe('not_found');
  });
});

describe('G2 labelled', () => {
  it('does not fill a value lifted from under a different label', () => {
    // The reader cites the Consignee label but the notify party's block.
    const lifted = party('Consignee', 3, [13, 14, 15, 16], { name: 'Agent Logistics LLC', address1: '1 Port Street', city: 'Elizabeth', state: 'NJ', postalCode: '07201', country: 'USA' });
    const r = run([house({ parties: [lifted] })]);
    expect(r.field('consigneeName')?.state).not.toBe('filled');
    expect(r.fields.filter((f) => f.state === 'filled' && /Agent Logistics/.test(f.value ?? ''))).toEqual([]);
  });

  it('does not fill a value whose label is not one we know', () => {
    const lines: Line[] = HOUSE_LINES.map((l, i) => (i === 16 ? ['Our Ref.', l[1], l[2]] : l));
    const r = run([house({ scalars: [scalar('bill_number', 'Our Ref.', 17, 'TOC17336569', 20)] }, lines)]);
    expect(r.field('houseBol')?.state).not.toBe('filled');
    expect(r.field('masterBol')?.state).not.toBe('filled');
  });

  it('lets the printed label decide the field, whatever the reader called it', () => {
    // The reader calls the sailing date an on-board date. The page says "Sailing Date".
    const r = run([house({ scalars: [scalar('document_title', null, null, 'House Bill of Lading', 1), scalar('on_board_date', 'Sailing Date', 23, '14 DEC 2026', 26)] })]);
    expect(r.field('estimatedDeparture')).toMatchObject({ state: 'filled', value: '2026-12-14' });
    expect(r.field('estimatedLading')).toBeUndefined();
  });

  it('finds the label on the page when the reader leaves it out', () => {
    const r = run([house({ containers: [{ value: 'CSQU3054383', line: 'p1.l31', label: null, labelLine: null }] })]);
    expect(r.field('containers[0].number')).toMatchObject({ state: 'filled', value: 'CSQU3054383' });
  });
});

describe('G4 valid', () => {
  it('refuses a container number whose check digit is wrong', () => {
    const lines: Line[] = HOUSE_LINES.map((l, i) => (i === 30 ? ['CSQU3054393', l[1], l[2]] : l));
    const r = run([house({ containers: [{ value: 'CSQU3054393', line: 'p1.l31', label: 'Container No.', labelLine: 'p1.l29' }] }, lines)]);
    expect(r.field('containers[0].number')).toMatchObject({ state: 'not_found', reason: 'RULE_FAILED' });
    expect(r.field('containers[0].number')!.ruleMessage).toContain('check digit');
  });

  it('uses six HS digits and refuses chapter 99', () => {
    expect(run([invoice()]).field('commodities[0].htsCode')).toMatchObject({ state: 'filled', value: '847130' });
    const lines: Line[] = INVOICE_LINES.map((l, i) => (i === 18 ? ['9999.99.0000', l[1], l[2]] : l));
    expect(run([invoice({}, lines)]).field('commodities[0].htsCode')).toMatchObject({ state: 'not_found', reason: 'RULE_FAILED' });
  });

  it('produces values the filing validator accepts', () => {
    const r = run([house(), invoice()]);
    const filled = Object.fromEntries(r.fields.filter((f) => f.state === 'filled').map((f) => [f.path, f.value!]));
    const result = validateFiling({
      filingType: 'ISF-10', houseBol: filled.houseBol, masterBol: filled.masterBol, scacCode: filled.scacCode,
      containers: [{ number: filled['containers[0].number'] }],
      commodities: [{ htsCode: filled['commodities[0].htsCode'], countryOfOrigin: filled['commodities[0].countryOfOrigin'], description: filled['commodities[0].description'] }],
      seller: { name: filled['seller.name'], country: filled['seller.country'] },
    });
    const formatErrors = result.errors.filter((e) => /^INVALID/.test(e.code) && /houseBol|masterBol|scacCode|containers|commodities|seller/.test(e.field));
    expect(formatErrors).toEqual([]);
  });
});

describe('G4 valid: the form\'s length limits', () => {
  it('offers a stated value that is too long for the form, and says the form does not have it yet', () => {
    // "Guangdong" is what the invoice prints for the seller's state; the form takes four characters there.
    const r = run([invoice()]);
    expect(r.field('seller.state')).toMatchObject({ state: 'check', reason: 'TOO_LONG', value: 'Guangdong', ruleMessage: '9 characters. The ISF takes 4.' });
    expect(r.field('seller.name')).toMatchObject({ state: 'filled', value: 'Acme Exports Co., Ltd.' });
  });

  it('reports an ISF element whose name is too long as not filled, with that reason', () => {
    const name = 'Shenzhen Brightway Electronics Company Limited';
    const lines: Line[] = INVOICE_LINES.map((l) => (l[0] === 'Acme Exports Co., Ltd.' ? [name, l[1], l[2]] : l));
    const r = run([invoice({ parties: [{ ...SELLER, name }, BUYER] }, lines)]);
    expect(r.field('seller.name')).toMatchObject({ state: 'check', reason: 'TOO_LONG', value: name });
    expect(r.missing.find((m) => m.element === 'Seller')).toMatchObject({ reason: 'TOO_LONG' });
  });
});

describe('wrapped cells and headers', () => {
  it('reads a header and a cell that wrap over two lines, whichever header line the reader cites', () => {
    for (const line of ['p1.l14', 'p1.l17']) {
      const columns = invoiceRead().columns.map((c) => (c.field === 'country_of_origin' ? { ...c, line } : c));
      const r = run([invoice({ columns })]);
      expect(r.field('commodities[0].countryOfOrigin')).toMatchObject({ state: 'filled', value: 'KR' });
      expect(r.field('commodities[0].countryOfOrigin')!.candidates[0].asPrinted).toBe('Republic of Korea');
    }
  });

  it('reads nothing from a column the reader did not point at, or pointed at under a label we do not know', () => {
    const r = run([invoice({ columns: invoiceRead().columns.filter((c) => c.field !== 'hs_code') })]);
    expect(r.field('commodities[0].quantity')).toMatchObject({ state: 'filled', value: '120' });
    expect(r.field('commodities[0].quantityUOM')).toMatchObject({ state: 'filled', value: 'CTN' });
    expect(r.field('commodities[0].htsCode')).toBeUndefined();
    // "Unit" is not an HS code header, whatever the reader says.
    const mislabelled = invoiceRead().columns.map((c) => (c.field === 'hs_code' ? { ...c, label: 'Unit', line: 'p1.l16' } : c));
    expect(run([invoice({ columns: mislabelled })]).field('commodities[0].htsCode')).toBeUndefined();
  });

  it('reads every row of a long table in order, with no row skipped, repeated or shifted', () => {
    const header = INVOICE_LINES.slice(0, 17);
    const body: Line[] = [];
    for (let i = 0; i < 40; i += 1) {
      const top = 0.33 + i * 0.014;
      body.push([`Item number ${i + 1}`, 0.07, top], [`${8400 + i}.10.0000`, 0.40, top], ['China', 0.55, top], [String(10 + i), 0.70, top], ['CTNS', 0.80, top]);
    }
    body.push(['TOTAL', 0.07, 0.33 + 40 * 0.014], ['1180', 0.70, 0.33 + 40 * 0.014]);
    const r = run([invoice({}, [...header, ...body])]);
    const hts = r.fields.filter((f) => /^commodities\[\d+\]\.htsCode$/.test(f.path));
    expect(hts).toHaveLength(40);
    for (let i = 0; i < 40; i += 1) {
      expect(r.field(`commodities[${i}].htsCode`)).toMatchObject({ state: 'filled', value: `${8400 + i}10` });
      expect(r.field(`commodities[${i}].description`)).toMatchObject({ state: 'filled', value: `Item number ${i + 1}` });
      expect(r.field(`commodities[${i}].quantity`)).toMatchObject({ state: 'filled', value: String(10 + i) });
    }
  });
});

describe('G7 whole: address parts', () => {
  it('fills address parts when the fixed grammar and the reader agree', () => {
    const r = run([invoice()]);
    expect(r.field('seller.address1')).toMatchObject({ state: 'filled', value: '12 Harbour Road' });
    expect(r.field('seller.zip')).toMatchObject({ state: 'filled', value: '518103' });
    expect(r.field('buyer.state')).toMatchObject({ state: 'filled', value: 'NJ' });
    expect(r.field('seller.country')).toMatchObject({ state: 'filled', value: 'CN' });
  });

  it('only offers the parts they disagree on, using the grammar', () => {
    // The reader has the province and the town the other way round.
    const swapped = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Guangdong', state: 'Shenzhen', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [swapped, BUYER] })]);
    expect(r.field('seller.name')!.state).toBe('filled');
    expect(r.field('seller.address1')!.state).toBe('filled');
    expect(r.field('seller.zip')!.state).toBe('filled');
    expect(r.field('seller.city')).toMatchObject({ state: 'check', value: 'Shenzhen' });
    expect(r.field('seller.state')).toMatchObject({ state: 'check', value: 'Guangdong' });
  });

  it('fills nothing from a block the grammar cannot account for', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i) => (i === 6 ? ['455 Commerce Drive, Edison, NJ 08837, USA No. 6 Bengong Road, Kaohsiung,', l[1], l[2]] : l));
    const glued = party('Buyer', 3, [5, 7], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive, Edison, NJ 08837, USA No. 6 Bengong Road, Kaohsiung,' });
    const r = run([invoice({ parties: [SELLER, glued] }, lines)]);
    expect(r.fields.filter((f) => f.path.startsWith('buyer.') && f.state === 'filled')).toEqual([]);
  });
});

describe('G7 whole: a reader that read the address and did not cut it up', () => {
  // The commonest reason an address was only offered: the reader copies "street, town, ST 12345, USA" into one
  // part. It has not disagreed with the grammar, it has not split. What happens next depends on the address.
  const lumpedBuyer = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', address2: 'Edison, NJ 08837', country: 'USA' });

  it('fills a US address printed a part per line when the reader copied the town line whole', () => {
    // "455 Commerce Drive" ends the street: "Edison" on the next line is the whole town.
    const r = run([invoice({ parties: [SELLER, lumpedBuyer] })]);
    expect(r.field('buyer.address1')).toMatchObject({ state: 'filled', value: '455 Commerce Drive' });
    expect(r.field('buyer.city')).toMatchObject({ state: 'filled', value: 'Edison' });
    expect(r.field('buyer.state')).toMatchObject({ state: 'filled', value: 'NJ' });
    expect(r.field('buyer.zip')).toMatchObject({ state: 'filled', value: '08837' });
    expect(r.field('buyer.country')).toMatchObject({ state: 'filled', value: 'US' });
    // The reader's second address line is the town line: it is not offered again as a street line.
    expect(r.field('buyer.address2')).toBeUndefined();
    // The same when the reader calls the whole town line the city.
    const asCity = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', city: 'Edison, NJ 08837', country: 'USA' });
    expect(run([invoice({ parties: [SELLER, asCity] })]).field('buyer.city')).toMatchObject({ state: 'filled', value: 'Edison' });
  });

  it('offers the town when the line above does not end in the street', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i): Line => (i === 6 ? ['One Harbour Way', l[1], l[2]] : l));
    const lumped = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: 'One Harbour Way', address2: 'Edison, NJ 08837', country: 'USA' });
    const r = run([invoice({ parties: [SELLER, lumped] }, lines)]);
    expect(r.field('buyer.city')).toMatchObject({ state: 'check', value: 'Edison' });
    expect(r.field('buyer.state')).toMatchObject({ state: 'filled', value: 'NJ' });
  });

  it('never fills half a town that wraps, however the reader lumped the address', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i): Line => (i === 6 ? ['1475 South 5070 West, Salt Lake', l[1], l[2]] : i === 8 ? ['City, UT 84104', l[1], l[2]] : l));
    const lumped = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '1475 South 5070 West, Salt Lake', address2: 'City, UT 84104', country: 'USA' });
    const r = run([invoice({ parties: [SELLER, lumped] }, lines)]);
    expect(r.field('buyer.city')!.state).toBe('check');
    expect(r.field('buyer.address1')!.state).toBe('check');
    expect(r.field('buyer.state')).toMatchObject({ state: 'filled', value: 'UT' });
    expect(r.field('buyer.zip')).toMatchObject({ state: 'filled', value: '84104' });
  });

  it('fills it when the whole address is one line in one part, country and all', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i): Line => (i === 6 ? ['455 Commerce Drive, Suite 300, Edison, NJ 08837, USA', l[1], l[2]] : l)).filter((_, i) => i !== 8 && i !== 10);
    const oneLine = party('Buyer', 3, [5, 7], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive, Suite 300, Edison, NJ 08837, USA' });
    const seller = party('Seller', 2, [4, 6, 8, 9], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [seller, oneLine], columns: [] }, lines)]);
    expect(r.field('buyer.address1')).toMatchObject({ state: 'filled', value: '455 Commerce Drive, Suite 300' });
    expect(r.field('buyer.city')).toMatchObject({ state: 'filled', value: 'Edison' });
    expect(r.field('buyer.state')).toMatchObject({ state: 'filled', value: 'NJ' });
    expect(r.field('buyer.zip')).toMatchObject({ state: 'filled', value: '08837' });
    expect(r.field('buyer.country')).toMatchObject({ state: 'filled', value: 'US' });
  });

  it('fills the state and ZIP of a US address when the reader gave them as one part', () => {
    const sloppy = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', city: 'Edison', state: 'NJ 08837', country: 'USA' });
    const r = run([invoice({ parties: [SELLER, sloppy] })]);
    expect(r.field('buyer.state')).toMatchObject({ state: 'filled', value: 'NJ' });
    expect(r.field('buyer.zip')).toMatchObject({ state: 'filled', value: '08837' });
  });

  it('only offers a foreign address the reader left in one piece: there the grammar alone can be wrong', () => {
    // "Shenzhen, Guangdong 518103" reads the same as "Bornova, Izmir 35060", where Izmir is the town and not a province.
    const lumped = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', address2: 'Shenzhen, Guangdong 518103', country: 'China' });
    const r = run([invoice({ parties: [lumped, BUYER] })]);
    expect(r.field('seller.name')!.state).toBe('filled');
    expect(r.field('seller.country')).toMatchObject({ state: 'filled', value: 'CN' });
    for (const part of ['address1', 'city', 'state', 'zip']) expect(r.field(`seller.${part}`)!.state, part).toBe('check');
  });

  it('does not fill a US address when the reader left out some of its text', () => {
    // The reader's parts do not add up to the address as printed: it did not read what the grammar read.
    const partial = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', country: 'USA' });
    const r = run([invoice({ parties: [SELLER, partial] })]);
    for (const part of ['city', 'state', 'zip']) expect(r.field(`buyer.${part}`)!.state, part).toBe('check');
    expect(r.field('buyer.address1')!.state).toBe('filled');
  });

  it('does not fill a US address when the reader puts a part somewhere else', () => {
    const moved = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports Inc.', address1: '455 Commerce Drive', city: 'NJ', state: 'Edison', postalCode: '08837', country: 'USA' });
    const r = run([invoice({ parties: [SELLER, moved] })]);
    expect(r.field('buyer.city')!.state).toBe('check');
    expect(r.field('buyer.state')!.state).toBe('check');
    expect(r.field('buyer.zip')!.state).toBe('filled');
  });

  it('takes two street lines from the reader as the one street the grammar read', () => {
    const lines: Line[] = [...INVOICE_LINES.map((l, i): Line => (i === 5 ? ['Lot 5, Block 2', l[1], l[2]] : l)), ['Harbour Estate', 0.07, 0.1375]];
    const twoLines = party('Seller', 2, [4, 6, 24, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: 'Lot 5, Block 2', address2: 'Harbour Estate', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [twoLines, BUYER] }, lines)]);
    expect(r.field('seller.address1')).toMatchObject({ state: 'filled', value: 'Lot 5, Block 2, Harbour Estate' });
    expect(r.field('seller.address2')).toBeUndefined();
    expect(r.field('seller.city')).toMatchObject({ state: 'filled', value: 'Shenzhen' });
  });

  it('takes the country as agreed when both name the same country in different words', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i) => (i === 7 ? ['Shenzhen, Guangdong 518103, P.R.', l[1], l[2]] : l));
    const r = run([invoice({}, lines)]);
    // The grammar reads "P.R. China" across the line break; the reader gave "China".
    expect(r.field('seller.country')).toMatchObject({ state: 'filled', value: 'CN' });
  });

  it('reads the rest of a block whose country it cannot pin to one country', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i) => (i === 9 ? ['Korea', l[1], l[2]] : l));
    const seller = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'Korea' });
    const r = run([invoice({ parties: [seller, BUYER] }, lines)]);
    expect(r.field('seller.city')).toMatchObject({ state: 'filled', value: 'Shenzhen' });
    expect(r.field('seller.country')).toMatchObject({ state: 'not_found', reason: 'RULE_FAILED' });
  });
});

describe('G7 whole: what the block itself leaves open', () => {
  // The reader and the grammar can agree and both be wrong. Where the print leaves it open, neither is believed.
  it('does not fill a name that may continue on the next line, even when the reader gives the same short name', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i) => (
      i === 4 ? ['Buyer Imports', l[1], l[2]] : i === 6 ? ['Distribution Centre', l[1], l[2]] : i === 8 ? ['455 Commerce Drive, Edison, NJ 08837', l[1], l[2]] : l));
    const short = party('Buyer', 3, [5, 7, 9, 11], { name: 'Buyer Imports', address1: '455 Commerce Drive', city: 'Edison', state: 'NJ', postalCode: '08837', country: 'USA' });
    const r = run([invoice({ parties: [SELLER, short] }, lines)]);
    expect(r.field('buyer.name')).toMatchObject({ state: 'check', value: 'Buyer Imports' });
    expect(r.field('buyer.address1')!.state).not.toBe('filled');
    // What the print does settle is still filled.
    expect(r.field('buyer.zip')).toMatchObject({ state: 'filled', value: '08837' });
    expect(r.field('buyer.country')).toMatchObject({ state: 'filled', value: 'US' });
  });

  it('does not fill a city when a province could be the city and no postcode settles it', () => {
    const lines: Line[] = INVOICE_LINES.map((l, i) => (
      i === 5 ? ['Lot A-2, Long Duc Industrial Park,', l[1], l[2]] : i === 7 ? ['Long Thanh, Dong Nai,', l[1], l[2]] : i === 9 ? ['Vietnam', l[1], l[2]] : l));
    const both = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: 'Lot A-2, Long Duc Industrial Park, Long Thanh', city: 'Dong Nai', country: 'Vietnam' });
    const r = run([invoice({ parties: [both, BUYER] }, lines)]);
    expect(r.field('seller.city')).toMatchObject({ state: 'check', value: 'Dong Nai' });
    expect(r.field('seller.address1')!.state).not.toBe('filled');
    expect(r.field('seller.name')).toMatchObject({ state: 'filled', value: 'Acme Exports Co., Ltd.' });
    expect(r.field('seller.country')).toMatchObject({ state: 'filled', value: 'VN' });
  });
});

describe('G7 whole: the block as printed, not as cited', () => {
  // A party block is the run of lines under its label, in its column. When the lines the reader cited are not
  // that run, the block is read off the page instead, and the reader's parts are held to it.
  it('reads a wrapped name off the page when the reader skipped its second line, and does not fill the half it gave', () => {
    // The name wraps: "…Sanayi ve" / "Ticaret Ltd. Sti.". The reader cites the first half and the address, not the line between.
    const lines: Line[] = [...INVOICE_LINES.map((l, i): Line => (i === 3 ? ['Acme Makina Sanayi ve', l[1], l[2]] : l)), ['Ticaret Ltd. Sti.', 0.07, 0.1225]];
    const skipped = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Makina Sanayi ve', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [skipped, BUYER] }, lines)]);
    // With the whole block in front of it the grammar joins the name. The reader gave half: the name is offered, not filled.
    expect(r.field('seller.name')).toMatchObject({ state: 'check', value: 'Acme Makina Sanayi ve Ticaret Ltd. Sti.' });
    // What the page settles and the reader agrees on is filled.
    expect(r.field('seller.address1')).toMatchObject({ state: 'filled', value: '12 Harbour Road' });
    expect(r.field('seller.city')).toMatchObject({ state: 'filled', value: 'Shenzhen' });
    expect(r.field('seller.country')).toMatchObject({ state: 'filled', value: 'CN' });
    expect(r.field('buyer.name')).toMatchObject({ state: 'filled', value: 'Buyer Imports Inc.' });
  });

  it('fills a wrapped name when its second line ends it and the reader gave the whole name', () => {
    const lines: Line[] = [...INVOICE_LINES.map((l, i): Line => (i === 3 ? ['Acme Exports Private', l[1], l[2]] : l)), ['Limited', 0.07, 0.1225]];
    const whole = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Private Limited', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [whole, BUYER] }, lines)]);
    expect(r.field('seller.name')).toMatchObject({ state: 'filled', value: 'Acme Exports Private Limited' });
    expect(r.field('seller.address1')).toMatchObject({ state: 'filled', value: '12 Harbour Road' });
  });

  it('does not fill a wrapped name the reader gave only half of', () => {
    const lines: Line[] = [...INVOICE_LINES.map((l, i): Line => (i === 3 ? ['Acme Exports Private', l[1], l[2]] : l)), ['Limited', 0.07, 0.1225]];
    const half = party('Seller', 2, [4, 6, 8, 10], { name: 'Acme Exports Private', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [half, BUYER] }, lines)]);
    expect(r.field('seller.name')).toMatchObject({ state: 'check', value: 'Acme Exports Private Limited' });
  });

  it('leaves out a line the reader pulled in from the next column', () => {
    const mixed = party('Seller', 2, [4, 6, 7, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [mixed, BUYER] })]);
    expect(r.field('seller.name')).toMatchObject({ state: 'filled', value: 'Acme Exports Co., Ltd.' });
    expect(r.field('seller.address1')).toMatchObject({ state: 'filled', value: '12 Harbour Road' });
    // The value shown to the user points at the block's own lines, not at the neighbour's.
    expect(r.field('seller.name')!.candidates[0].source.boxes).toHaveLength(4);
  });

  it('fills nothing the reader took from the next column', () => {
    // The reader gives the buyer's street as the seller's. It is not in the seller's block as printed.
    const lifted = party('Seller', 2, [4, 7, 8, 10], { name: 'Acme Exports Co., Ltd.', address1: '455 Commerce Drive', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const r = run([invoice({ parties: [lifted, BUYER] })]);
    expect(r.fields.filter((f) => f.path.startsWith('seller.') && f.state === 'filled')).toEqual([]);
  });

  it('ends the block at the next label and at a gap', () => {
    // A second manufacturer is printed straight under the first, and a remark stands apart below it.
    const lines: Line[] = [
      ['Commercial Invoice', 0.4, 0.05],
      ['MANUFACTURER 1: Acme Exports Co., Ltd.', 0.07, 0.10], ['12 Harbour Road, Shenzhen, Guangdong 518103, China', 0.07, 0.112],
      ['MANUFACTURER 2: Delta Knit Ltd.', 0.07, 0.124], ['Plot 9, Export Zone, Dhaka, 1341, Bangladesh', 0.07, 0.136],
      ['Goods of mixed origin', 0.07, 0.17],
    ];
    // The reader cites the right first lines and then runs each block on too far.
    const first = party('MANUFACTURER 1', 2, [2, 3, 4], { name: 'Acme Exports Co., Ltd.', address1: '12 Harbour Road', city: 'Shenzhen', state: 'Guangdong', postalCode: '518103', country: 'China' });
    const second = party('MANUFACTURER 2', 4, [4, 5, 6], { name: 'Delta Knit Ltd.', address1: 'Plot 9, Export Zone', city: 'Dhaka', postalCode: '1341', country: 'Bangladesh' });
    const r = run([invoice({ parties: [first, second], columns: [] }, lines)]);
    expect(r.field('manufacturer.name')).toMatchObject({ state: 'filled', value: 'Acme Exports Co., Ltd.' });
    expect(r.field('manufacturer.city')).toMatchObject({ state: 'filled', value: 'Shenzhen' });
    expect(r.field('additionalManufacturers[0].name')).toMatchObject({ state: 'filled', value: 'Delta Knit Ltd.' });
    expect(r.field('additionalManufacturers[0].city')).toMatchObject({ state: 'filled', value: 'Dhaka' });
  });

  it('leaves a block alone when the lines the reader cited are the block', () => {
    const r = run([invoice()]);
    expect(r.field('seller.name')!.candidates[0].source.boxes).toHaveLength(4);
    expect(r.fields.filter((f) => f.path.startsWith('seller.') && f.state === 'filled').length).toBeGreaterThanOrEqual(5);
  });
});

describe('a list of container numbers that wraps', () => {
  const second = `MSKU123456${containerCheckDigit('MSKU123456')}`;
  const wrapped: Line[] = [...HOUSE_LINES.map((l, i): Line => (i === 30 ? ['CSQU3054383,', l[1], l[2]] : l)), [second, 0.07, 0.45]];

  it('takes the number on the line below a trailing comma, even when the reader cited only the first line', () => {
    const r = run([house({}, wrapped)]);
    const numbers = r.fields.filter((f) => f.path.startsWith('containers[') && f.state === 'filled').map((f) => f.value).sort();
    expect(numbers).toEqual(['CSQU3054383', second].sort());
  });

  it('takes them all when the reader gives the whole list as one value on the first line', () => {
    const joined = house({ containers: [{ value: `CSQU3054383, ${second}`, line: 'p1.l31', label: 'Container No.', labelLine: 'p1.l29' }] }, wrapped);
    const numbers = run([joined]).fields.filter((f) => f.path.startsWith('containers[') && f.state === 'filled').map((f) => f.value).sort();
    expect(numbers).toEqual(['CSQU3054383', second].sort());
  });

  it('still refuses a continued number whose check digit is wrong', () => {
    const bad: Line[] = [...wrapped.slice(0, -1), ['MSKU1234560', 0.07, 0.45]];
    const r = run([house({}, bad)]);
    expect(r.fields.filter((f) => f.path.startsWith('containers[') && f.state === 'filled').map((f) => f.value)).toEqual(['CSQU3054383']);
    expect(r.fields.some((f) => f.path.startsWith('containers[') && f.reason === 'RULE_FAILED')).toBe(true);
  });

  it('does not read on past a line that does not end the list with a comma', () => {
    const lines: Line[] = [...HOUSE_LINES, [second, 0.07, 0.45]];
    const r = run([house({}, lines)]);
    expect(r.fields.filter((f) => f.path.startsWith('containers[')).map((f) => f.value)).toEqual(['CSQU3054383']);
  });
});

describe('fields the reader cut short or left out', () => {
  const bill = (extra: Line[], scalars: ScalarFact[], over: Partial<DocumentRead> = {}): Input => ({
    doc: page('house', [
      ['House Bill of Lading', 0.4, 0.05],
      ['B/L NO.: TOC17336569', 0.07, 0.10], ['MASTER B/L NO.: MAEU240817365', 0.36, 0.10],   // 2 3
      ...extra,
    ]),
    read: read({
      scalars: [
        scalar('document_title', null, null, 'House Bill of Lading', 1),
        scalar('bill_number', 'B/L NO.', 2, 'TOC17336569', 2), scalar('master_bill_reference', 'MASTER B/L NO.', 3, 'MAEU240817365', 3),
        ...scalars,
      ],
      ...over,
    }),
  });
  const vessel = (value: string) => scalar('vessel_and_voyage', 'VESSEL/VOY', 4, value, 4);

  it('reads the second line of a vessel and voyage field that wraps, when the first line alone has no voyage', () => {
    // "JIN HE YUAN 7" is the whole vessel name. Cut at the line break, the 7 was offered as the voyage.
    const r = run([bill([['VESSEL/VOY: JIN HE YUAN 7', 0.36, 0.14], ['V.UH512A', 0.36, 0.152]], [vessel('JIN HE YUAN 7')])]);
    expect(r.field('vesselName')).toMatchObject({ state: 'filled', value: 'JIN HE YUAN 7' });
    expect(r.field('voyageNumber')).toMatchObject({ state: 'filled', value: 'UH512A' });
    const plain = run([bill([['VESSEL/VOY: SILVERFJORD TRADER', 0.36, 0.14], ['V.UH512A', 0.36, 0.152]], [vessel('SILVERFJORD TRADER')])]);
    expect(plain.field('vesselName')).toMatchObject({ state: 'filled', value: 'SILVERFJORD TRADER' });
    expect(plain.field('voyageNumber')).toMatchObject({ state: 'filled', value: 'UH512A' });
  });

  it('does not run a vessel field on into the next field, another column, or a line set apart', () => {
    const label = run([bill([['VESSEL/VOY: JIN HE YUAN 7', 0.36, 0.14], ['PORT OF LOADING: Ningbo', 0.36, 0.152]], [vessel('JIN HE YUAN 7')])]);
    expect(label.field('voyageNumber')).toMatchObject({ state: 'check', value: '7' });
    const column = run([bill([['VESSEL/VOY: JIN HE YUAN 7', 0.36, 0.14], ['V.UH512A', 0.66, 0.152]], [vessel('JIN HE YUAN 7')])]);
    expect(column.field('voyageNumber')).toMatchObject({ state: 'check', value: '7' });
    const apart = run([bill([['VESSEL/VOY: JIN HE YUAN 7', 0.36, 0.14], ['V.UH512A', 0.36, 0.19]], [vessel('JIN HE YUAN 7')])]);
    expect(apart.field('voyageNumber')).toMatchObject({ state: 'check', value: '7' });
  });

  it('leaves a vessel field alone when its own line already holds the voyage', () => {
    const r = run([bill([['VESSEL/VOY: EVER GIVEN V.123E', 0.36, 0.14], ['FREIGHT PREPAID', 0.36, 0.152]], [vessel('EVER GIVEN V.123E')])]);
    expect(r.field('vesselName')).toMatchObject({ state: 'filled', value: 'EVER GIVEN' });
    expect(r.field('voyageNumber')).toMatchObject({ state: 'filled', value: '123E' });
  });

  it('reads a labelled date off its own line when the reader did not report it', () => {
    const r = run([bill([['SAILING DATE: Dec 20, 2026', 0.66, 0.19]], [])]);
    expect(r.field('estimatedDeparture')).toMatchObject({ state: 'filled', value: '2026-12-20' });
    expect(r.field('estimatedDeparture')!.candidates[0].source.label).toBe('SAILING DATE');
  });

  it('reads a vessel field the reader did not report, wrapped or not', () => {
    const r = run([bill([['VESSEL/VOY: JIN HE YUAN 7', 0.36, 0.14], ['V.UH512A', 0.36, 0.152]], [])]);
    expect(r.field('vesselName')).toMatchObject({ state: 'filled', value: 'JIN HE YUAN 7' });
    expect(r.field('voyageNumber')).toMatchObject({ state: 'filled', value: 'UH512A' });
  });

  it('takes nothing off the page for a field when the page is not plain about it', () => {
    // Two lines under the same label: which one is the sailing date is not for code to pick.
    const twice = run([bill([['SAILING DATE: Dec 20, 2026', 0.66, 0.19], ['SAILING DATE: Dec 27, 2026', 0.66, 0.23]], [])]);
    expect(twice.field('estimatedDeparture')).toBeUndefined();
    // Another field's label on the same line: the value does not end where the line does.
    const glued = run([bill([['SAILING DATE: Dec 20, 2026 ETA: Jan 9, 2027', 0.5, 0.19]], [])]);
    expect(glued.field('estimatedDeparture')).toBeUndefined();
    // A line the reader flagged as addressed to software is never read for values.
    const flagged = run([bill([['SAILING DATE: Dec 20, 2026', 0.66, 0.19]], [], { anomalyLines: ['p1.l4'] })]);
    expect(flagged.field('estimatedDeparture')).toBeUndefined();
  });

  it('keeps the reader\'s value when it did report the field', () => {
    const r = run([bill([['SAILING DATE: Dec 20, 2026', 0.66, 0.19]], [scalar('etd', 'SAILING DATE', 4, 'Dec 20, 2026', 4)])]);
    expect(r.field('estimatedDeparture')).toMatchObject({ state: 'filled', value: '2026-12-20' });
    expect(r.field('estimatedDeparture')!.candidates).toHaveLength(1);
  });

  it('does not read fields off the page that are not about the voyage or the bill', () => {
    // A country of origin or an invoice number on a line of its own is left to the reader.
    const r = run([{ doc: page('invoice', [...INVOICE_LINES, ['COUNTRY OF ORIGIN: Vietnam', 0.07, 0.40]]), read: invoiceRead() }]);
    expect(r.field('commodities[0].countryOfOrigin')).toMatchObject({ state: 'filled', value: 'KR' });
  });
});

describe('G5 unconflicted', () => {
  const packingList = (sellerName: string): Input => ({
    doc: page('packing-list', INVOICE_LINES.slice(0, 11).map((l, i) => (i === 3 ? [sellerName, l[1], l[2]] : i === 0 ? ['Packing List', l[1], l[2]] : l))),
    read: read({ documentType: 'packing_list', parties: [{ ...SELLER, name: sellerName }] }),
  });

  it('shows both values when two documents state different ones, and fills neither', () => {
    const r = run([invoice(), packingList('Acme Global Exports Co., Ltd.')]);
    const seller = r.field('seller.name')!;
    expect(seller.state).toBe('conflict');
    expect(seller.value).toBeUndefined();
    expect(seller.candidates.map((c) => [c.value, c.source.documentId])).toEqual([['Acme Exports Co., Ltd.', 'invoice'], ['Acme Global Exports Co., Ltd.', 'packing-list']]);
  });

  it('does not call a difference of case or punctuation a conflict', () => {
    expect(run([invoice(), packingList('ACME EXPORTS CO LTD')]).field('seller.name')!.state).toBe('filled');
  });

  it('never lets an assumed value conflict with a stated one', () => {
    // The bill's shipper could be offered as the seller; the invoice states the seller.
    const lines: Line[] = HOUSE_LINES.map((l, i) => (i === 3 ? ['Some Forwarder Ltd.', l[1], l[2]] : l));
    const r = run([house({ parties: [{ ...SHIPPER, name: 'Some Forwarder Ltd.' }, CONSIGNEE] }, lines), invoice()]);
    expect(r.field('seller.name')).toMatchObject({ state: 'filled', value: 'Acme Exports Co., Ltd.' });
  });

  it('shows containers that are not on every document that lists containers', () => {
    const lines: Line[] = [...INVOICE_LINES.slice(0, 11).map((l, i): Line => (i === 0 ? ['Packing List', l[1], l[2]] : l)), ['Container No.', 0.07, 0.30], ['CSQU3054383, MSKU1234565', 0.07, 0.315]];
    const pl: Input = {
      doc: page('packing-list', lines),
      read: read({ documentType: 'packing_list', containers: [{ value: 'CSQU3054383', line: 'p1.l13', label: 'Container No.', labelLine: 'p1.l12' }, { value: 'MSKU1234565', line: 'p1.l13', label: 'Container No.', labelLine: 'p1.l12' }] }),
    };
    const r = run([house(), pl]);
    const containers = r.fields.filter((f) => f.path.startsWith('containers['));
    expect(containers.find((f) => f.state === 'filled')).toMatchObject({ value: 'CSQU3054383' });
    expect(containers.find((f) => f.state === 'conflict')!.candidates.map((c) => c.value)).toEqual(['MSKU1234565']);
  });

  it('does not fill a field another document also states but could not be read there', () => {
    // The packing list has a Seller block too, but the reader's name for it is not on the page.
    const r = run([invoice(), { ...packingList('Acme Exports Co., Ltd.'), read: read({ documentType: 'packing_list', parties: [{ ...SELLER, name: 'Acme Exports Company' }] }) }]);
    expect(r.field('seller.name')!.state).not.toBe('conflict');
    expect(['filled', 'check']).toContain(r.field('seller.name')!.state);
  });
});

describe('house and master bills', () => {
  const MASTER_LINES: Line[] = [
    ['Bill of Lading', 0.4, 0.05], ['Shipper', 0.07, 0.10], ['Consignee', 0.51, 0.10],
    ['Golden Tide Shipping Agency', 0.07, 0.115], ['Westgate Cargo Agents Inc.', 0.51, 0.115],
    ['9 Wharf Road', 0.07, 0.13], ['500 Terminal Avenue', 0.51, 0.13],
    ['Shanghai', 0.07, 0.145], ['Long Beach, CA 90802', 0.51, 0.145],
    ['China', 0.07, 0.16], ['USA', 0.51, 0.16],
    ['B/L No.', 0.07, 0.30], ['MAEU240817365', 0.07, 0.315],
  ];
  const master: Input = {
    doc: page('master', MASTER_LINES),
    read: read({
      scalars: [scalar('document_title', null, null, 'Bill of Lading', 1), scalar('bill_number', 'B/L No.', 12, 'MAEU240817365', 13)],
      parties: [
        party('Shipper', 2, [4, 6, 8, 10], { name: 'Golden Tide Shipping Agency', address1: '9 Wharf Road', city: 'Shanghai', country: 'China' }),
        party('Consignee', 3, [5, 7, 9, 11], { name: 'Westgate Cargo Agents Inc.', address1: '500 Terminal Avenue', city: 'Long Beach', state: 'CA', postalCode: '90802', country: 'USA' }),
      ],
    }),
  };

  it('treats a bill whose number starts with a carrier SCAC, with no master reference, as a master bill', () => {
    expect(billKind(verifyDocument(master.doc, master.read))).toBe('master');
    const r = run([master]);
    expect(r.field('masterBol')).toMatchObject({ state: 'filled', value: 'MAEU240817365' });
    expect(r.field('houseBol')).toBeUndefined();
    // On a master bill the consignee may be an agent: offered, not filled.
    expect(r.field('consigneeName')).toMatchObject({ state: 'check', value: 'Westgate Cargo Agents Inc.' });
  });

  it('ignores the master bill\'s agents when a house bill is supplied', () => {
    const r = run([house(), master]);
    expect(r.field('consigneeName')).toMatchObject({ state: 'filled', value: 'Buyer Imports Inc.' });
    expect(JSON.stringify(r.fields)).not.toContain('Westgate Cargo Agents');
    expect(r.crossChecks).toContainEqual({ code: 'MASTER_BILL_MATCHES', ok: true, values: ['MAEU240817365'] });
  });

  it('offers a bill number for both fields when nothing says which bill it is', () => {
    const lines: Line[] = MASTER_LINES.map((l, i) => (i === 12 ? ['XYZ-2026-0042', l[1], l[2]] : l));
    const r = run([{ doc: page('bill', lines), read: read({ scalars: [scalar('bill_number', 'B/L No.', 12, 'XYZ-2026-0042', 13)] }) }]);
    expect(r.field('houseBol')).toMatchObject({ state: 'check', value: 'XYZ-2026-0042' });
    expect(r.field('masterBol')).toMatchObject({ state: 'check', value: 'XYZ-2026-0042' });
  });
});

describe('what is never produced', () => {
  it('lists the ISF elements that are not filled, and always the two numbers it never reads', () => {
    const r = run([house(), invoice()]);
    const missing = Object.fromEntries(r.missing.map((m) => [m.element, m.reason]));
    expect(missing['Importer of record number']).toBe('NEVER_READ');
    expect(missing['Consignee number']).toBe('NEVER_READ');
    expect(missing['Consolidator (stuffer)']).toBe('NOT_IN_DOCUMENTS');
    expect(missing['Manufacturer (or supplier)']).toBe('ROLE_ASSUMED');
    expect(missing).not.toHaveProperty('Seller');
    expect(missing).not.toHaveProperty('HTS number');
  });

  it('has no field for tax identifiers or bond data, whatever the reader says', () => {
    const r = run([house(), invoice()]);
    for (const f of r.fields) expect(f.path).not.toMatch(/importerNumber|consigneeNumber|bond/i);
  });

  it('proposes nothing from a document that is not a shipping document', () => {
    const r = run([{ doc: page('quote', [['Freight Quotation', 0.4, 0.05], ['Consignee', 0.07, 0.1], ['Buyer Imports Inc.', 0.07, 0.115]]), read: read({ documentType: 'other', parties: [party('Consignee', 2, [3], { name: 'Buyer Imports Inc.' })] }) }]);
    expect(r.fields).toEqual([]);
  });

  it('keeps an ISF-5 to ISF-5 fields and offers the shipper as the booking party', () => {
    const r = run([house(), invoice()], 'ISF-5');
    expect(r.fields.some((f) => /^(seller|buyer|consignee|importerName|estimated)/.test(f.path))).toBe(false);
    expect(r.field('isf5.bookingPartyName')).toMatchObject({ state: 'check', value: 'Acme Exports Co., Ltd.' });
    expect(r.field('houseBol')!.state).toBe('filled');
  });
});

describe('tables the page makes hard', () => {
  it('does not take line numbers for descriptions when two headers come through as one line', () => {
    const lines: Line[] = [
      ...INVOICE_LINES.slice(0, 11),
      ['NO. DESCRIPTION OF GOODS', 0.06, 0.30], ['HTS', 0.55, 0.30],
      ['1', 0.06, 0.33], ['Polyester backpacks 25L', 0.095, 0.33], ['4202.92.0000', 0.55, 0.33],
      ['2', 0.06, 0.345], ['Steel hexagon bolts M10 x 50', 0.095, 0.345], ['7318.15.9000', 0.55, 0.345],
      ['zinc plated', 0.095, 0.357],
    ];
    const columns = [{ field: 'description' as const, label: 'DESCRIPTION OF GOODS', line: 'p1.l12' }, { field: 'hs_code' as const, label: 'HTS', line: 'p1.l13' }];
    const r = run([invoice({ columns }, lines)]);
    expect(r.field('commodities[0].htsCode')).toMatchObject({ state: 'filled', value: '420292' });
    expect(r.field('commodities[0].description')).toMatchObject({ value: 'Polyester backpacks 25L' });
    expect(r.field('commodities[1].description')).toMatchObject({ value: 'Steel hexagon bolts M10 x 50 zinc plated' });
    expect(r.fields.filter((f) => f.path.endsWith('.description')).map((f) => f.value)).not.toContain('1');
  });

  it('matches a header whatever units the reader left on or off it', () => {
    const lines: Line[] = [
      ['Packing List', 0.4, 0.05], ['Quantity', 0.50, 0.30], ['Unit', 0.60, 0.30], ['GROSS', 0.80, 0.30], ['WEIGHT (KG)', 0.80, 0.312],
      ['120', 0.50, 0.34], ['CTNS', 0.60, 0.34], ['1426', 0.80, 0.34],
    ];
    for (const [label, line] of [['GROSS WEIGHT (KG)', 'p1.l5'], ['Gross Weight', 'p1.l4']] as const) {
      const r = run([{ doc: page('packing-list', lines), read: read({ documentType: 'packing_list', columns: [
        { field: 'quantity', label: 'Quantity', line: 'p1.l2' }, { field: 'unit', label: 'Unit', line: 'p1.l3' }, { field: 'gross_weight', label, line },
      ] }) }]);
      expect(r.field('commodities[0].weight')).toMatchObject({ state: 'filled', value: '1426' });
      expect(r.field('commodities[0].weightUOM')).toMatchObject({ state: 'filled', value: 'K' });
    }
  });

  it('reads every row when quantity and unit share one column and one header ("QTY UOM")', () => {
    // Right-aligned cells of different widths: each must land in the one column, or its row is lost.
    const right = (text: string, edge: number, top: number): Line => [text, edge - text.length * 0.007, top];
    const lines: Line[] = [
      ['Packing List', 0.4, 0.05],
      ['DESCRIPTION OF GOODS', 0.11, 0.30], ['QTY UOM', 0.564, 0.30], ['G.W. KG', 0.885, 0.30],
      ['Cotton bath towels', 0.11, 0.33], right('169 CTNS', 0.630, 0.33), right('2332.2', 0.936, 0.33),
      ['Cookware sets', 0.11, 0.345], right('74 PCS', 0.630, 0.345), right('547.6', 0.936, 0.345),
      ['Garden hose reels', 0.11, 0.36], right('5 PLT', 0.630, 0.36), right('90.5', 0.936, 0.36),
    ];
    const asTwo = [{ field: 'quantity' as const, label: 'QTY', line: 'p1.l3' }, { field: 'unit' as const, label: 'UOM', line: 'p1.l3' }];
    const asOne = [{ field: 'quantity' as const, label: 'QTY UOM', line: 'p1.l3' }];
    for (const quantityColumns of [asTwo, asOne]) {
      const r = run([{ doc: page('packing-list', lines), read: read({ documentType: 'packing_list', columns: [
        { field: 'description', label: 'DESCRIPTION OF GOODS', line: 'p1.l2' }, ...quantityColumns, { field: 'gross_weight', label: 'G.W. KG', line: 'p1.l4' },
      ] }) }]);
      expect(r.fields.filter((f) => f.path.endsWith('.weight')).map((f) => f.value)).toEqual(['2332.2', '547.6', '90.5']);
      expect(r.fields.filter((f) => f.path.endsWith('.quantity')).map((f) => [f.state, f.value])).toEqual([['filled', '169'], ['filled', '74'], ['filled', '5']]);
      expect(r.fields.filter((f) => f.path.endsWith('.quantityUOM')).map((f) => f.value)).toEqual(['CTN', 'PCS', 'PLT']);
    }
  });

  it('finds a wrapped header when the reader names each of its lines as a column', () => {
    // "GROSS" over "WEIGHT (KG)", reported as two gross weight columns called "GROSS" and "WEIGHT (KG)". Neither is a header by itself.
    const lines: Line[] = [
      ['Packing List', 0.4, 0.05], ['Quantity', 0.50, 0.30], ['Unit', 0.60, 0.30], ['NET WEIGHT', 0.70, 0.30], ['GROSS', 0.80, 0.30], ['WEIGHT (KG)', 0.80, 0.312],
      ['120', 0.50, 0.34], ['CTNS', 0.60, 0.34], ['1300', 0.70, 0.34], ['1426', 0.80, 0.34],
    ];
    const r = run([{ doc: page('packing-list', lines), read: read({ documentType: 'packing_list', columns: [
      { field: 'quantity', label: 'Quantity', line: 'p1.l2' }, { field: 'unit', label: 'Unit', line: 'p1.l3' }, { field: 'net_weight', label: 'NET WEIGHT', line: 'p1.l4' },
      { field: 'gross_weight', label: 'GROSS', line: 'p1.l5' }, { field: 'gross_weight', label: 'WEIGHT (KG)', line: 'p1.l6' },
    ] }) }]);
    expect(r.field('commodities[0].weight')).toMatchObject({ state: 'filled', value: '1426' });
    expect(r.field('commodities[0].weightUOM')).toMatchObject({ state: 'filled', value: 'K' });
  });

  it('does not make a gross weight column out of a net weight header', () => {
    // The reader calls "WEIGHT (KG)" under "NET" a gross weight. The cell as printed says net: no weight is offered.
    const lines: Line[] = [
      ['Packing List', 0.4, 0.05], ['Quantity', 0.50, 0.30], ['Unit', 0.60, 0.30], ['NET', 0.80, 0.30], ['WEIGHT (KG)', 0.80, 0.312],
      ['120', 0.50, 0.34], ['CTNS', 0.60, 0.34], ['1300', 0.80, 0.34],
    ];
    const r = run([{ doc: page('packing-list', lines), read: read({ documentType: 'packing_list', columns: [
      { field: 'quantity', label: 'Quantity', line: 'p1.l2' }, { field: 'unit', label: 'Unit', line: 'p1.l3' }, { field: 'gross_weight', label: 'WEIGHT (KG)', line: 'p1.l5' },
    ] }) }]);
    expect(r.field('commodities[0].weight')).toBeUndefined();
  });

  it('reads a cell that wraps over five lines in a narrow column', () => {
    const cell = ['Brilliant', 'Harvest', 'International', '(HK) Co.,', 'Limited'];
    const lines: Line[] = [
      ['Commercial Invoice', 0.4, 0.05],
      ['MANUFACTURER 1: Kotare Apiaries Ltd', 0.07, 0.10], ['212 Maunga Road, Tauranga, 3173, New Zealand', 0.07, 0.112],
      ['MANUFACTURER 2: Brilliant Harvest International (HK) Co., Limited', 0.07, 0.14], ['Flat B, 18 Hung To Road, Kowloon, Hong Kong', 0.07, 0.152],
      ['Description', 0.07, 0.30], ['HS Code', 0.40, 0.30], ['Manufacturer', 0.58, 0.30],
      ['Organic white quinoa', 0.07, 0.33], ['1008.50.9000', 0.40, 0.33], ...cell.map((text, i): Line => [text, 0.58, 0.33 + i * 0.012]),
    ];
    const r = run([invoice({
      parties: [
        party('MANUFACTURER 1', 2, [2, 3], { name: 'Kotare Apiaries Ltd', address1: '212 Maunga Road', city: 'Tauranga', postalCode: '3173', country: 'New Zealand' }),
        party('MANUFACTURER 2', 4, [4, 5], { name: 'Brilliant Harvest International (HK) Co., Limited', address1: 'Flat B, 18 Hung To Road', city: 'Kowloon', country: 'Hong Kong' }),
      ],
      columns: [{ field: 'description', label: 'Description', line: 'p1.l6' }, { field: 'hs_code', label: 'HS Code', line: 'p1.l7' }, { field: 'manufacturer', label: 'Manufacturer', line: 'p1.l8' }],
    }, lines)]);
    expect(r.field('commodities[0].manufacturerIndex')).toMatchObject({ state: 'filled', value: '1' });
  });

  const billWithGoods = (goods: Array<[string, number]>): Input => ({
    doc: page('house', [...HOUSE_LINES.slice(0, 31), ...goods.map(([text, top]): Line => [text, 0.42, top])]),
    read: houseRead({ columns: [{ field: 'description', label: 'Description of Goods', line: 'p1.l30' }] }),
  });

  it('shows a conflict when the HS code printed on the bill differs from the invoice', () => {
    const r = run([billWithGoods([['Laptop computer 14 inch HS CODE: 8473.30.9000', 0.435]]), invoice()]);
    const hts = r.field('commodities[0].htsCode')!;
    expect(hts.state).toBe('conflict');
    expect(hts.candidates.map((c) => c.value).sort()).toEqual(['847130', '847330']);
  });

  it('does not take a remark printed across the page under the table for a cargo line', () => {
    // It starts at the left margin and runs in under the description column. Counted as a row, it left the bill
    // with one row more than the invoice, and the disagreement between them was only offered as a value to check.
    const remark: Line = ["SHIPPER'S LOAD, STOW AND COUNT. FREIGHT COLLECT. SAID TO CONTAIN.", 0.07, 0.47];
    const withRemark: Input = {
      doc: page('house', [...HOUSE_LINES.slice(0, 31), ['Laptop computer 14 inch HS CODE: 8473.30.9000', 0.42, 0.435], remark]),
      read: houseRead({ columns: [{ field: 'description', label: 'Description of Goods', line: 'p1.l30' }] }),
    };
    const hts = run([withRemark, invoice()]).field('commodities[0].htsCode')!;
    expect(hts.state).toBe('conflict');
    expect(hts.candidates.map((c) => c.value).sort()).toEqual(['847130', '847330']);
  });

  it('reads a wrapped goods description on the bill as one row', () => {
    const r = run([billWithGoods([['Laptop computer 14 inch with accessories', 0.435], ['HS CODE: 8471.30.1000', 0.447]]), invoice()]);
    expect(r.field('commodities[0].htsCode')).toMatchObject({ state: 'filled', value: '847130' });
  });

  it('does not fill a cargo value another document also states in rows it cannot line up', () => {
    // The bill lists two goods lines with HS codes; the invoice has one row. A disagreement could be hiding.
    const r = run([billWithGoods([['Laptop computer HS CODE: 8471.30.1000', 0.435], ['Spare parts HS CODE: 8473.30.9000', 0.46]]), invoice()]);
    expect(r.field('commodities[0].htsCode')).toMatchObject({ state: 'check', reason: 'UNREADABLE_ELSEWHERE', value: '847130' });
    // Values the bill does not state are unaffected.
    expect(r.field('commodities[0].quantity')!.state).toBe('filled');
  });
});

describe('several manufacturers', () => {
  const lines: Line[] = [
    ['Commercial Invoice', 0.4, 0.05],
    ['Manufacturer 1', 0.07, 0.10], ['Manufacturer 2', 0.51, 0.10],
    ['Busan Hanbit Cable Co., Ltd.', 0.07, 0.115], ['Dhaka Deltaknit Apparels Ltd.', 0.51, 0.115],
    ['31 Noksansandan Road', 0.07, 0.13], ['Plot 9, Ashulia Export Zone', 0.51, 0.13],
    ['Busan, 46752', 0.07, 0.145], ['Dhaka, 1341', 0.51, 0.145],
    ['Republic of Korea', 0.07, 0.16], ['Bangladesh', 0.51, 0.16],
  ];
  const first = party('Manufacturer 1', 2, [4, 6, 8, 10], { name: 'Busan Hanbit Cable Co., Ltd.', address1: '31 Noksansandan Road', city: 'Busan', postalCode: '46752', country: 'Republic of Korea' });
  const second = party('Manufacturer 2', 3, [5, 7, 9, 11], { name: 'Dhaka Deltaknit Apparels Ltd.', address1: 'Plot 9, Ashulia Export Zone', city: 'Dhaka', postalCode: '1341', country: 'Bangladesh' });

  it('puts each manufacturer in the slot its printed number says', () => {
    const r = run([{ doc: page('invoice', lines), read: read({ documentType: 'commercial_invoice', parties: [second, first] }) }]);
    expect(r.field('manufacturer.name')).toMatchObject({ state: 'filled', value: 'Busan Hanbit Cable Co., Ltd.' });
    expect(r.field('additionalManufacturers[0].name')).toMatchObject({ state: 'filled', value: 'Dhaka Deltaknit Apparels Ltd.' });
  });

  it('does not move the second manufacturer into the first slot when the first was not read', () => {
    const r = run([{ doc: page('invoice', lines), read: read({ documentType: 'commercial_invoice', parties: [second] }) }]);
    expect(r.field('manufacturer.name')).toBeUndefined();
    expect(r.field('additionalManufacturers[0].name')).toMatchObject({ state: 'filled', value: 'Dhaka Deltaknit Apparels Ltd.' });
    expect(r.missing.map((m) => m.element)).toContain('Manufacturer (or supplier)');
  });
});
