/** Moving around the entry wizard: ?step= links, jumping between steps, and what Review says. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AbiDocument } from '@/api/client';
import ABIDocumentWizard from '../ABIDocumentWizard';

const flush = vi.hoisted(() => vi.fn(async () => undefined));
const doc = {
  id: 'e1', status: 'DRAFT', updatedAt: '2026-12-01T10:00:00.000Z',
  payload: {
    entryType: '01', modeOfTransport: '11', bond: { type: '8' }, payment: { typeCode: 1 }, location: { portOfEntry: '2704' },
    manifest: [{ ports: { portOfUnlading: '2709' } }],
  },
} as unknown as AbiDocument;

vi.mock('@/hooks/useAbiDocument', () => ({
  useAbiDocument: (id?: string) => ({ data: id ? { data: doc } : undefined, isLoading: false, isError: false }),
  useAbiDocumentAutosave: () => ({ save: vi.fn(), flush, isSaving: false, error: null }),
  useCreateAbiDocument: () => ({ mutateAsync: vi.fn(async () => ({ data: doc })) }),
  useSendAbiDocument: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDutyEstimate: () => ({ data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useHtsUnits: () => ({}),
}));
vi.mock('@/components/abi-wizard/CbpPreflightCard', () => ({ CbpPreflightCard: () => null }));

const open = (path: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/abi-documents/new" element={<ABIDocumentWizard />} />
        <Route path="/abi-documents/:id/edit" element={<ABIDocumentWizard />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const title = () => document.getElementById('step-title')?.textContent;
const stepButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^Step \\d: ${name}`) });

beforeEach(() => flush.mockClear());

describe('?step=', () => {
  it.each([
    ['entry', 'Entry'], ['importer', 'Importer'], ['consignee', 'Consignee'], ['manifest', 'Manifest'],
    ['invoices', 'Invoices'], ['review', 'Review'], ['nonsense', 'Entry'], ['', 'Entry'],
  ])('"%s" opens %s', (step, expected) => {
    open(`/abi-documents/e1/edit?step=${step}`);
    expect(title()).toBe(expected);
  });
});

describe('jumping between steps', () => {
  it('goes anywhere on an existing entry, saving before Review', async () => {
    open('/abi-documents/e1/edit');
    fireEvent.click(stepButton('Invoices'));
    await waitFor(() => expect(title()).toBe('Invoices'));
    expect(flush).not.toHaveBeenCalled();
    fireEvent.click(stepButton('Review'));
    await waitFor(() => expect(title()).toBe('Review'));
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('does not call a skipped, incomplete step done', () => {
    open('/abi-documents/e1/edit?step=review');
    expect(stepButton('Consignee').getAttribute('aria-label')).toBe('Step 3: Consignee');
  });

  it('a new entry still goes step by step', () => {
    open('/abi-documents/new?step=invoices');
    expect(title()).toBe('Entry');
    expect(stepButton('Invoices')).toBeDisabled();
  });
});

describe('Review', () => {
  it('names codes the way CBP does', () => {
    open('/abi-documents/e1/edit?step=review');
    for (const text of ['01 Consumption, free and dutiable', '11 Vessel, containerized', '8 Continuous', '1 Individual payment']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText(/^2704 Los Angeles/)).toBeInTheDocument();
    expect(screen.getByText(/^2709 Long Beach/)).toBeInTheDocument();
  });
});
