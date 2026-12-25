import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DutyEstimateResult } from '@/api/client';
import { EntryMoney } from '../EntryMoney';
import { dutyByKind } from '../money';

const { estimateDuty } = vi.hoisted(() => ({ estimateDuty: vi.fn() }));
vi.mock('@/api/client', () => ({ abiDocumentsApi: { estimateDuty } }));

const line = (lineNumber: number, tariffs: Array<[string, number, number]>, valueDollars: number) => ({
  lineNumber, valueDollars, htsNumbers: tariffs.map(([h]) => h),
  tariffs: tariffs.map(([htsNumber, value, dutyCents]) => ({ htsNumber, valueDollars: value, dutyCents })),
  dutyCents: tariffs.reduce((s, [, , d]) => s + d, 0), mpfCents: 0, hmfCents: 0, adCvdCents: 0,
});
const priced: Extract<DutyEstimateResult, { estimable: true }> = {
  estimable: true,
  applicabilityDate: '20261201',
  conversions: [],
  totals: {
    valueDollars: 13600, dutyCents: 382500, mpfCents: 3464, hmfCents: 1250, adCvdCents: 0, totalCents: 387214,
    fees: [{ classCode: '499', label: 'MPF', amountCents: 3464 }, { classCode: '501', label: 'HMF', amountCents: 1250 }],
  },
  lines: [
    line(1, [['99038803', 0, 250000], ['8507600020', 10000, 34000]], 10000),
    line(2, [['99038803', 0, 90000], ['8544429090', 3600, 8500]], 3600),
  ],
};
const show = (result: unknown) => {
  estimateDuty.mockResolvedValue({ data: result });
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EntryMoney entryId="e1" /></QueryClientProvider>);
};
const row = (label: string | RegExp) => within(screen.getByText(label).closest('div')!);

beforeEach(() => { estimateDuty.mockReset(); });

describe('dutyByKind', () => {
  it('writes the rate date out, as the server sends it (YYYYMMDD)', async () => {
    show(priced);
    expect(await screen.findByText(/the rates for Dec 1, 2026/)).toBeInTheDocument();
  });

  it('adds up each kind of duty over the lines', () => {
    expect(dutyByKind(priced)).toEqual([
      { label: 'Regular duty', cents: 42500 },
      { label: 'Section 301 duty', cents: 340000 },
    ]);
  });
  it('names only the programs it knows', () => {
    const lines = [line(1, [['99039401', 0, 100], ['99034501', 0, 200], ['99039999', 0, 300], ['8703230100', 5, 400]], 5)];
    expect(dutyByKind({ ...priced, lines, totals: { ...priced.totals, dutyCents: 1000 } }).map((k) => k.label))
      .toEqual(['Regular duty', 'Section 232 duty', 'Section 201 duty', 'Other chapter 99 duty']);
  });
  it('shows one figure when the lines do not add up to the total', () => {
    expect(dutyByKind({ ...priced, totals: { ...priced.totals, dutyCents: 1 } })).toEqual([{ label: 'Duty', cents: 1 }]);
  });
});

describe('EntryMoney', () => {
  it('shows value, duty by kind, fees and total as our estimate', async () => {
    show(priced);
    expect(await screen.findByRole('heading', { name: 'Estimated duty and fees' })).toBeInTheDocument();
    expect(row('Total entered value').getByText('$13,600.00')).toBeInTheDocument();
    expect(row('Regular duty').getByText('$425.00')).toBeInTheDocument();
    expect(row('Section 301 duty').getByText('$3,400.00')).toBeInTheDocument();
    expect(row('Merchandise processing fee (MPF)').getByText('$34.64')).toBeInTheDocument();
    expect(row('Harbor maintenance fee (HMF)').getByText('$12.50')).toBeInTheDocument();
    expect(row('Estimated total').getByText('$3,872.14')).toBeInTheDocument();
    expect(screen.getByText(/Our estimate, not a CBP figure\./)).toBeInTheDocument();
  });
  it('says what is missing when it cannot price the entry', async () => {
    show({ estimable: false, issues: [{ field: 'manifest.0.invoices.0.items.0.htsNumber', message: 'Enter the HTS number' }] });
    expect(await screen.findByText('We cannot estimate this entry yet.')).toBeInTheDocument();
    expect(screen.getByText('Enter the HTS number')).toBeInTheDocument();
  });
  it('says so when the estimate fails to load', async () => {
    estimateDuty.mockRejectedValue(new Error('x'));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EntryMoney entryId="e1" /></QueryClientProvider>);
    expect(await screen.findByText('We could not load the estimate.')).toBeInTheDocument();
  });
});
