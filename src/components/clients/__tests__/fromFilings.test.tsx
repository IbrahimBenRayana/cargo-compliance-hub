import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { PastImporter } from '@/types/client';
import ClientsFromFilingsPage from '@/pages/ClientsFromFilingsPage';

const api = vi.hoisted(() => ({ pastImporters: vi.fn(), addPastImporters: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'operator' }));
vi.mock('@/api/client', () => ({ clientsApi: api }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: auth.role, features: { clientFiles: true } } }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const row = (ref: string, over: Partial<PastImporter> = {}): PastImporter => ({ ref, number: '12-3456789', names: [`Name ${ref}`], isfs: 2, entries: 1, lastUsed: '2026-12-01T12:00:00Z', ...over });
const answer = (ready: PastImporter[], unclear: PastImporter[] = [], leftOut = 0) => ({ ready, unclear, totals: { ready: ready.length, unclear: unclear.length }, leftOut });
let where = '';
function Where() { where = useLocation().pathname; return null; }
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/clients/from-filings']}><Where /><Routes><Route path="/clients/from-filings" element={<ClientsFromFilingsPage />} /><Route path="*" element={null} /></Routes></MemoryRouter>
  </QueryClientProvider>,
);
const addButton = () => screen.getAllByRole('button', { name: /^Add \d/ })[0];

beforeEach(() => { vi.clearAllMocks(); auth.role = 'operator'; api.addPastImporters.mockResolvedValue({ added: 2, skipped: 0 }); });

it('ticks the plain ones only, and sends the names as they stand', async () => {
  api.pastImporters.mockResolvedValue(answer([row('a'), row('b')], [row('c', { reason: 'NAMES', names: ['New', 'Old'] }), row('d', { reason: 'NO_NAME', names: [] }), row('e', { reason: 'NOT_A_NUMBER', number: null })], 3));
  show();
  const first = await screen.findByRole('region', { name: 'Ready to add' });
  const second = screen.getByRole('region', { name: 'Check first' });
  expect(addButton()).toHaveTextContent('Add 2 clients');
  expect(within(second).getAllByRole('checkbox').map((c) => c.getAttribute('aria-checked'))).toEqual(['false', 'false']);
  expect(within(second).getByText(/different names for this number: New, Old/)).toBeInTheDocument();
  expect(screen.getByText(/3 filings left out/)).toBeInTheDocument();
  // Without a name it cannot be ticked.
  expect(within(second).getAllByRole('checkbox')[1]).toBeDisabled();
  fireEvent.click(within(first).getByRole('checkbox', { name: 'Add Name b' }));
  fireEvent.change(within(second).getAllByLabelText('Client name')[1], { target: { value: ' Typed ' } });
  fireEvent.click(within(second).getAllByRole('checkbox')[1]);
  api.pastImporters.mockResolvedValue(answer([row('b')]));
  fireEvent.click(addButton());
  await waitFor(() => expect(api.addPastImporters).toHaveBeenCalledWith([{ ref: 'a', number: '12-3456789', name: 'Name a' }, { ref: 'd', number: '12-3456789', name: 'Typed', reason: 'NO_NAME' }]));
  // What is left stays on screen, as I left it.
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Check first' })).toBeNull());
  expect(screen.getByRole('checkbox', { name: 'Add Name b' })).toHaveAttribute('aria-checked', 'false');
  expect(where).toBe('/clients/from-filings');
});

it('goes to the clients once everything is added', async () => {
  api.pastImporters.mockResolvedValue(answer([row('a')]));
  show();
  await screen.findByRole('region', { name: 'Ready to add' });
  fireEvent.click(addButton());
  await waitFor(() => expect(where).toBe('/clients'));
});

it('a failed save says so and can be tried again; a failed read too', async () => {
  api.pastImporters.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(answer([row('a')]));
  api.addPastImporters.mockRejectedValueOnce(new Error('offline'));
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByRole('region', { name: 'Ready to add' });
  fireEvent.click(addButton());
  expect(await screen.findByRole('alert')).toHaveTextContent('none will be added twice');
  expect(where).toBe('/clients/from-filings');
});

it('says when there is nothing, and is not there for a viewer', async () => {
  api.pastImporters.mockResolvedValue(answer([]));
  const page = show();
  expect(await screen.findByText('Nothing to add.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  page.unmount();
  vi.clearAllMocks();
  auth.role = 'viewer';
  show();
  expect(api.pastImporters).not.toHaveBeenCalled();
});

it('a tick and a name do not follow a filing to another number, and a ticked name stays', async () => {
  api.pastImporters.mockResolvedValue(answer([row('a')], [row('b', { reason: 'UNPROVEN' }), row('c', { reason: 'NAMES', names: ['New', 'Old'] })]));
  show();
  await screen.findByRole('region', { name: 'Check first' });
  api.addPastImporters.mockRejectedValue(new Error('offline'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Add Name b' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Add New' }));
  api.pastImporters.mockResolvedValue(answer([], [row('b', { reason: 'UNPROVEN', number: '98-7654321' }), row('c', { reason: 'NAMES', names: ['Newest', 'New', 'Old'] })]));
  fireEvent.click(addButton());
  expect(await screen.findByRole('checkbox', { name: 'Add Name b' })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Add Name b' })).toHaveAttribute('aria-checked', 'false'));
  expect(screen.getByRole('checkbox', { name: 'Add New' })).toHaveAttribute('aria-checked', 'true');
});

it('says so when the list could not be read again, and adds nothing from it', async () => {
  api.pastImporters.mockResolvedValueOnce(answer([row('a')], [row('b', { reason: 'UNPROVEN' })])).mockRejectedValue(new Error('offline'));
  show();
  await screen.findByRole('region', { name: 'Ready to add' });
  fireEvent.click(addButton());
  expect(await screen.findByText(/may be out of date/)).toBeInTheDocument();
  expect(addButton()).toBeDisabled();
});
