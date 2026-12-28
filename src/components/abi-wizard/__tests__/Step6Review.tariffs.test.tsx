/** Review shows the tariff check, and the estimate says what it covers before anyone checks. */
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ABIDocumentDraft, AbiDocument } from '@/api/client';
import Step6Review from '../Step6Review';
import { VN_DRESSER } from './fixtures/rateAnswers';

vi.mock('../CbpPreflightCard', () => ({ CbpPreflightCard: () => null }));
vi.mock('@/api/client', () => ({
  dutyCalculationApi: { calculate: vi.fn(async () => ({ data: { items: [VN_DRESSER] } })) },
  complianceApi: { pgaLookup: vi.fn(async () => ({ flags: [] })) },
  abiDocumentsApi: {
    estimateDuty: vi.fn(async () => ({
      data: { estimable: true, applicabilityDate: '20261229', totals: { dutyCents: 0, mpfCents: 3464, hmfCents: 1250, adCvdCents: 0, totalCents: 4714, fees: [] }, lines: [] },
    })),
  },
}));

it('says the estimate covers only the numbers on the entry, and adds one from the check', async () => {
  const onChange = vi.fn();
  const value = {
    entryType: '01', modeOfTransport: '11', dates: { entryDate: '20261229' },
    manifest: [{ invoices: [{ items: [{ htsNumber: '9403509080', origin: { country: 'VN' }, values: { currency: 'USD', totalValueOfGoods: 10000 } }] }] }],
  } as unknown as ABIDocumentDraft;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Step6Review value={value} onChange={onChange} doc={{ id: 'e1', updatedAt: '2026-12-24T10:00:00Z' } as AbiDocument} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/includes only the tariff numbers on this entry/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check additional tariffs' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add 9903.05.84 to line 1' }));
  expect(onChange.mock.calls[0][0].manifest[0].invoices[0].items[0].additionalHtsNumbers).toEqual(['99030584']);
});
