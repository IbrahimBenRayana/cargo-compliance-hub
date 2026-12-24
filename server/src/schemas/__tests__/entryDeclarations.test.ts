/** What a filer declares to CBP is asked for, never filled in for them. */
import { describe, it, expect } from 'vitest';
import { createABIDocumentSchema, entryDataIssues, saveABIDocumentSchema } from '../abiDocument.js';
import { entryBody } from '../../services/__tests__/fixtures/entryBody.js';

const messages = (body: unknown) => entryDataIssues(body).map((i) => i.message);
const invoice = (body: any) => body.manifest[0].invoices[0];

describe('related parties (40-record column 56)', () => {
  it('must be answered before sending', () => {
    const body = entryBody();
    delete invoice(body).relatedParties;
    expect(messages(body)).toEqual(['Invoice 1, related parties: missing']);
  });
  it('is not filled in on save, from the app or the public API', () => {
    const payload = { manifest: [{ invoices: [{ invoiceNumber: 'I-1' }] }] };
    for (const schema of [saveABIDocumentSchema, createABIDocumentSchema]) {
      expect(invoice(schema.parse({ payload }).payload)).not.toHaveProperty('relatedParties');
    }
  });
});

describe('the value of the goods (50-record columns 25-34)', () => {
  it('must be typed; zero is a value CBP takes', () => {
    const body = entryBody();
    const { values } = invoice(body).items[0];
    values.totalValueOfGoods = 0;
    expect(messages(body)).toEqual([]);
    delete values.totalValueOfGoods;
    expect(messages(body)).toEqual(['Invoice 1, line 1, total value: missing']);
  });
});

it('does not ask for an exchange rate: CBP\'s certified one is used', () => {
  const body = entryBody();
  delete (invoice(body) as any).exchangeRate;
  delete invoice(body).items[0].values.exchangeRate;
  expect(messages(body)).toEqual([]);
});

describe('importer of record number (11-record, usage note f)', () => {
  const withIor = (number: string) => {
    const body = entryBody();
    body.ior.number = number;
    return messages(body);
  };
  it.each(['12-3456789', '12-345678900', '123-45-6789', '261303-12345'])('takes %s', (n) => expect(withIor(n)).toEqual([]));
  it.each(['123456789', '12-345678', 'PENDING', '12-3456789A', 'AB-1234567'])('refuses %s with an example', (n) => {
    expect(withIor(n)).toEqual([expect.stringMatching(/^Importer of record, number: Use an EIN \(12-3456789/)]);
  });
});

it('takes CBP\'s two-letter packaging codes (Appendix B: CT is a carton)', () => {
  const body = entryBody();
  body.manifest[0].quantityUOM = 'CT';
  expect(messages(body)).toEqual([]);
});
