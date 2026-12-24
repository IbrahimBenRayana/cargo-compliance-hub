/** Review shows the dollars CBP receives, or says plainly that there are none yet. */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ABIDocumentDraft, DutyEstimateResult } from '@/api/client';
import { InvoiceSummary, declaredTotal } from '../InvoiceSummary';

const line = (currency: string, totalValueOfGoods?: number, exchangeRate = 1.5) => ({ values: { currency, exchangeRate, totalValueOfGoods } });
const draft = (...invoices: ReturnType<typeof line>[][]) => ({
  manifest: [{ invoices: invoices.map((items, i) => ({ invoiceNumber: `INV-${i + 1}`, relatedParties: 'N', exchangeRate: 1.5, currency: items[0].values.currency, items })) }],
}) as unknown as ABIDocumentDraft;
const estimate = (...valueDollars: number[]) => ({
  estimable: true, totals: { valueDollars: valueDollars.reduce((a, b) => a + b, 0) }, lines: valueDollars.map((v, i) => ({ lineNumber: i + 1, valueDollars: v })),
  conversions: [{ currency: 'EUR', amount: 5000, usd: 5796, rate: 1.1592, rateDate: '2026-10-09' }],
}) as unknown as DutyEstimateResult;

describe('declaredTotal', () => {
  it('adds dollar lines as typed: a stored rate changes nothing', () => {
    expect(declaredTotal(draft([line('USD', 100), line('USD', 50.4)]), undefined)).toBe('$150');
  });
  it('is the total CBP receives for a foreign invoice', () => {
    expect(declaredTotal(draft([line('EUR', 5000)]), estimate(5796))).toBe('$5,796');
  });
  it('never shows foreign money as dollars', () => {
    expect(declaredTotal(draft([line('EUR', 5000)], [line('USD', 100)]), undefined)).toBe('EUR 5,000 + USD 100');
  });
});

describe('InvoiceSummary', () => {
  it('shows the amount, the dollars for CBP and the rate used', () => {
    render(<InvoiceSummary draft={draft([line('USD', 100)], [line('EUR', 5000)])} estimate={estimate(100, 5796)} />);
    expect(screen.getByRole('row', { name: /INV-1 USD 100 \$100 No/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /INV-2 EUR 5,000 \$5,796 No/ })).toBeTruthy();
    expect(screen.getByText("CBP's certified rate: EUR 1.1592 on 2026-10-09.")).toBeTruthy();
  });
  it('says when a foreign invoice has no dollar value yet, and a missing or zero value', () => {
    render(<InvoiceSummary draft={draft([line('EUR', 5000)], [line('USD')], [line('USD', 0)])} />);
    expect(screen.getByRole('row', { name: /INV-1 EUR 5,000 Not converted yet/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /INV-2 Value missing/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /INV-3 USD 0 \$0/ })).toBeTruthy();
  });
});
