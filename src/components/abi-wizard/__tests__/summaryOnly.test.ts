import { expect, it } from 'vitest';
import { validateAbiDraft } from '../Step6Review';

it('tells what only the summary needs from what the release needs too', () => {
  const { missing, summaryOnly } = validateAbiDraft({ manifest: [{ invoices: [{ items: [{}] }] }] } as never);
  expect(missing).toEqual(expect.arrayContaining(summaryOnly));
  expect(summaryOnly).toEqual(expect.arrayContaining(['Entry Date', 'Payment Type', 'FIRMS Code', 'Port of Unlading', 'Invoice 1: Invoice Number', 'Invoice 1 Item 1: SKU']));
  for (const both of ['Entry Number', 'Port of Entry', 'IOR Number', 'Consignee Name', 'Invoice 1: Currency', 'Invoice 1 Item 1: HTS (10 digits)']) {
    expect(missing).toContain(both);
    expect(summaryOnly).not.toContain(both);
  }
});
