import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const m = vi.hoisted(() => ({ list: vi.fn(), submit: vi.fn(), bulk: vi.fn(), cbp: vi.fn() }));
vi.mock('@/api/client', () => ({
  filingsApi: { list: m.list, submit: m.submit, stats: vi.fn() },
  templatesApi: { list: vi.fn().mockResolvedValue({ data: [] }) },
  bulkApi: { submit: m.bulk, delete: vi.fn() },
  exportApi: {},
  organizationApi: { cbpIdentity: m.cbp },
  billingApi: { subscription: vi.fn().mockResolvedValue({ noCharge: true }) },
}));

import ShipmentsListClassic from '../ShipmentsListClassic';
import { toast } from 'sonner';

const toastError = vi.spyOn(toast, 'error');

const draft = (id: string, houseBol: string) => ({
  id, houseBol, masterBol: `M${houseBol}`, filingType: 'ISF-10', status: 'draft', importerName: 'Acme Imports', importerNumber: null,
  commodities: [], createdAt: '2026-01-01T00:00:00Z', cutoff: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.list.mockResolvedValue({ data: [draft('f1', 'HB1'), draft('f2', 'HB2')], pagination: { total: 2, page: 1, limit: 100, totalPages: 1 } });
  m.submit.mockResolvedValue({});
  m.bulk.mockResolvedValue({ submitted: 2, failed: 0 });
  m.cbp.mockResolvedValue({ cbp: { filerCode: null, isfFilerModeDefault: 'SIGMA', sigmaFilerCode: 'S7P', environment: 'CERT' } });
  mount();
});

const mount = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><ShipmentsListClassic /></MemoryRouter>
    </QueryClientProvider>,
  );

const confirm = async () => {
  const dialog = await screen.findByRole('alertdialog');
  await within(dialog).findByText(/S7P/);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send to CBP' }));
};

describe('sending from the classic list', () => {
  it('asks before one ISF goes to CBP', async () => {
    await screen.findByText('MHB1');
    fireEvent.click(screen.getAllByTitle('Submit to CBP')[0]);
    await screen.findByRole('alertdialog');
    expect(m.submit).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => expect(m.submit).toHaveBeenCalledTimes(1));
  });

  it('asks before a batch goes to CBP', async () => {
    await screen.findByText('MHB1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select MHB1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select MHB2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit 2' }));
    expect(await screen.findByRole('alertdialog', { name: 'Send 2 ISFs to CBP?' })).toBeInTheDocument();
    expect(m.bulk).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => expect(m.bulk).toHaveBeenCalledTimes(1));
  });

  it('names the missing fields when an ISF is refused', async () => {
    m.submit.mockRejectedValue({ body: { code: 'ISF_DATA_INCOMPLETE', error: 'This ISF is missing required information.', issues: [{ field: 'seller.city', message: 'seller: city is required' }] } });
    await screen.findByText('MHB1');
    fireEvent.click(screen.getAllByTitle('Submit to CBP')[0]);
    await confirm();
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0][0]).toContain('seller.city: seller: city is required');
  });
});

it('says more than 20 cannot go at once before anything is confirmed', async () => {
  cleanup();
  m.list.mockResolvedValue({ data: Array.from({ length: 21 }, (_, i) => draft(`f${i}`, `HB${i}`)), pagination: { total: 21, page: 1, limit: 100, totalPages: 1 } });
  mount();
  await screen.findByText('MHB20');
  for (const box of screen.getAllByRole('checkbox', { name: /^Select MHB/ })) fireEvent.click(box);
  expect(screen.getByRole('button', { name: 'Submit 21' })).toBeDisabled();
  expect(screen.getByText('You can send up to 20 at a time. Deselect 1 to continue.')).toBeInTheDocument();
});
