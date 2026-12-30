import { describe, expect, it } from 'vitest';
import type { AbiDocument, CargoReleaseView } from '@/api/client';
import { shownStatus } from '../cbpErrors';
import { canGoFirst, releaseErrors, summaryDue, summaryStatus } from '../release';

const release = (over: Partial<CargoReleaseView> = {}) => ({ status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, acceptedAt: '2026-12-02T10:00:00.000Z', live: true, ...over }) as CargoReleaseView;
const entry = (over: Partial<AbiDocument> = {}) => ({ status: 'DRAFT', cbpState: 'NOT_ON_FILE', cargoRelease: release(), ...over }) as AbiDocument;

it('names an entry by its release only while the summary has not gone', () => {
  expect(shownStatus(entry())).toBe('RELEASE_ACCEPTED');
  expect(shownStatus(entry({ cargoRelease: release({ status: 'RELEASED' }) }))).toBe('RELEASED');
  expect(shownStatus(entry({ status: 'SENT', pendingAction: 'ADD' }))).toBe('SENT');
  expect(shownStatus(entry({ status: 'ACCEPTED', cbpState: 'ON_FILE' }))).toBe('ACCEPTED');
  expect(shownStatus(entry({ status: 'CANCELLED', cargoRelease: release({ status: 'CANCELLED', cbpState: 'CANCELLED' }) }))).toBe('CANCELLED');
  expect(shownStatus(entry({ cargoRelease: release({ live: false }) }))).toBe('DRAFT');
});

it('tells a rejected summary from an older rejection of the whole entry', () => {
  expect(summaryStatus(entry({ status: 'REJECTED', respondedAt: '2026-12-01T10:00:00.000Z' }))).toBe('DRAFT');
  expect(summaryStatus(entry({ status: 'REJECTED', respondedAt: '2026-12-05T10:00:00.000Z' }))).toBe('REJECTED');
});

describe('the due date', () => {
  it.each([[6, 'info', '6 working days left'], [5, 'soon', '5 working days left'], [1, 'soon', '1 working day left'], [0, 'soon', 'due today'], [-1, 'urgent', '1 working day late']])('%i days: %s', (summaryDaysLeft, tone, left) => {
    expect(summaryDue(release({ summaryDue: '20270329', summaryDaysLeft }))).toEqual({ text: 'Summary due by Mar 29, 2027', left, tone });
  });
  it('is not there before CBP names a release date', () => {
    expect(summaryDue(release({ summaryDue: null, summaryDaysLeft: null }))).toBeNull();
  });
});

it('leaves out what only the summary needs, and nothing else', () => {
  const x = 'Required';
  expect(Object.keys(releaseErrors({
    firms: x, 'dates.entryDate': x, 'payment.typeCode': x, 'location.destinationStateUS': x, 'ports.portOfUnlading': x, quantityUOM: x,
    'invoices.0.invoiceNumber': x, 'invoices.0.items.0.sku': x, 'invoices.0.items.0.weight.gross': x, 'invoices.0.items.0.adCvdCases': x,
    entryNumber: x, 'location.portOfEntry': x, 'bill.mBOL': x, quantity: x, 'bond.type': x, 'invoices.0.items': x, 'invoices.0.items.0.htsNumber': x, 'invoices.0.items.0.parties': x, 'invoices.0.currency': x,
  }))).toEqual(['entryNumber', 'location.portOfEntry', 'bill.mBOL', 'quantity', 'bond.type', 'invoices.0.items', 'invoices.0.items.0.htsNumber', 'invoices.0.items.0.parties', 'invoices.0.currency']);
});

it('goes first for types 01, 03 and 11 by vessel, air, rail or truck', () => {
  expect(canGoFirst({ entryType: '03', modeOfTransport: '40' })).toBe(true);
  expect(canGoFirst({ entryType: '86', modeOfTransport: '40' })).toBe(false);
  expect(canGoFirst({ entryType: '01', modeOfTransport: '50' })).toBe(false);
  expect(canGoFirst({})).toBe(false);
});
