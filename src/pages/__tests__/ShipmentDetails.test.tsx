import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const submit = vi.hoisted(() => vi.fn());
const FILING = vi.hoisted(() => ({
  id: 'f1', filingType: 'ISF-10', status: 'rejected', cbpState: 'NOT_ON_FILE', masterBol: 'MAEU1', houseBol: 'HBL1', importerName: 'Acme Imports',
  commodities: [], containers: [], cutoff: null, createdAt: '2025-12-01T00:00:00.000Z', statusHistory: [],
}));
vi.mock('@/api/client', async (original) => {
  const never = () => new Promise(() => {});
  const real = await original<Record<string, unknown>>();
  const quiet = Object.fromEntries(Object.entries(real).map(([k, v]) => [k, k.endsWith('Api') ? new Proxy({}, { get: () => never }) : v]));
  return {
    ...quiet,
    filingsApi: new Proxy({ get: async () => FILING, submit }, { get: (t, k) => (t as Record<string | symbol, unknown>)[k] ?? never }),
    organizationApi: { cbpIdentity: async () => ({ cbp: { filerCode: null, isfFilerModeDefault: 'SIGMA', sigmaFilerCode: 'S7P', environment: 'CERT' } }) },
  };
});
import ShipmentDetails from '../ShipmentDetails';

it('lists the missing fields when a resubmit is refused', async () => {
  submit.mockRejectedValue({ body: { code: 'ISF_DATA_INCOMPLETE', error: 'This ISF is missing required information.', issues: [{ field: 'seller.city', message: 'seller: city is required' }] } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/shipments/f1']}><Routes><Route path="/shipments/:id" element={<ShipmentDetails />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click((await screen.findAllByRole('button', { name: 'Resubmit' }))[0]);
  const confirm = await screen.findByRole('alertdialog');
  await within(confirm).findByText(/S7P/);
  fireEvent.click(within(confirm).getByRole('button', { name: 'Send to CBP' }));
  expect(await screen.findByText('seller: city is required')).toBeInTheDocument();
  expect(screen.getByText('seller.city')).toBeInTheDocument();
});
