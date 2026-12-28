/** Suppliers on the client page: the typed manufacturer ID, the suggested one, and those on past filings. */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Client, SeenSupplier, Supplier } from '@/types/client';
import { ClientSuppliers } from '../ClientSuppliers';

const api = vi.hoisted(() => ({ name: 'suppliers', list: vi.fn(), seen: vi.fn(), suggest: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock('@/api/client', () => ({ clientsApi: {}, suppliersApi: api }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const CLIENT = { id: 'c1', name: 'Acme', numbers: [] } as unknown as Client;
const S: Supplier = { id: 's1', version: 2, name: 'Shenzhen Battery Co', address: '123 Pudong Ave', city: 'Shanghai', state: null, postalCode: '200001', country: 'CN', mid: 'CNSHEBAT123SHA', suggested: { mid: 'CNSHEBAT123SHA', other: null }, files: [] };
const seen = (over: Partial<SeenSupplier> = {}): SeenSupplier => ({ name: 'Taiwan Bolt Co', address: '1288 Zhongshan Rd', city: 'Taipei', state: null, postalCode: null, country: 'TW', supplierIds: [], isfs: 0, entries: 2, lastSeen: '2026-12-01T10:00:00Z', ...over });

const all = (list: SeenSupplier[], unsaved = list.filter((s) => s.supplierIds.length === 0).length) => ({ seen: list, unsaved });

const show = (role = 'operator') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClientSuppliers client={CLIENT} role={role} /></QueryClientProvider>);
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const value = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockResolvedValue([S]);
  api.seen.mockResolvedValue(all([]));
  api.suggest.mockResolvedValue(null);
});

it('says when the typed ID is not the one the name and address give, and only then', async () => {
  api.list.mockResolvedValue([S, { ...S, id: 's2', name: 'Other Way Ltd', mid: 'CNOTHERW1SHA', suggested: { mid: 'CNOTH1SHA', other: 'CNOTHERW1SHA' } }]);
  const first = show();
  expect(await screen.findByText('CNSHEBAT123SHA')).toBeInTheDocument();
  expect(screen.queryByText(/give/)).toBeNull();
  first.unmount();
  api.list.mockResolvedValue([{ ...S, mid: 'CNSHEBAT999SHA' }]);
  show();
  expect(await screen.findByText(/The name and address give/)).toHaveTextContent('CNSHEBAT123SHA');
});

it('shows a suggestion as a suggestion when no ID was entered', async () => {
  api.list.mockResolvedValue([{ ...S, mid: null }]);
  show();
  expect(await screen.findByText(/No manufacturer ID entered/)).toHaveTextContent('Suggested: CNSHEBAT123SHA');
});

it('says on how many filings it was seen', async () => {
  api.seen.mockResolvedValue(all([seen({ name: S.name, supplierIds: ['s1'], isfs: 1, entries: 2 })]));
  show();
  expect(await screen.findByText(/On 1 ISF and 2 entries, last on Dec 1, 2026/)).toBeInTheDocument();
  expect(screen.queryByText(/not saved here/)).toBeNull();
});

it('adds one from past filings with its details filled in, and leaves the ID to the person', async () => {
  api.seen.mockResolvedValue(all([seen()]));
  api.suggest.mockResolvedValue({ mid: 'TWTAIBOL1288TAI', other: null });
  api.add.mockResolvedValue({ ...S, id: 'new' });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Add Taiwan Bolt Co' }));
  expect([value(/^Name/), value(/^Street/), value(/^City/), value(/^Country/), value(/^Manufacturer ID/)]).toEqual(['Taiwan Bolt Co', '1288 Zhongshan Rd', 'Taipei', 'TW', '']);
  expect(await screen.findByText('TWTAIBOL1288TAI')).toBeInTheDocument();
  expect(value(/^Manufacturer ID/)).toBe('');
  press('Use TWTAIBOL1288TAI');
  expect(value(/^Manufacturer ID/)).toBe('TWTAIBOL1288TAI');
  expect(screen.getByLabelText(/^Manufacturer ID/)).toHaveFocus();
  press('Add');
  await waitFor(() => expect(api.add).toHaveBeenCalled());
  expect(api.add.mock.calls[0][3]).toEqual({ name: 'Taiwan Bolt Co', address: '1288 Zhongshan Rd', city: 'Taipei', state: '', postalCode: '', country: 'TW', mid: 'TWTAIBOL1288TAI' });
});

it('asks again when the details change, and never shows the answer for older ones', async () => {
  api.suggest.mockImplementation(async (p: { name: string }) => ({ mid: p.name === S.name ? 'CNSHEBAT123SHA' : 'CNNEWNAM123SHA', other: null }));
  show();
  fireEvent.click(await screen.findByRole('button', { name: /^Edit/ }));
  const dialog = within(screen.getByRole('dialog'));
  await waitFor(() => expect(dialog.getByText('CNSHEBAT123SHA')).toBeInTheDocument());
  type(/^Name/, 'New Name Co');
  expect(dialog.queryByText('CNSHEBAT123SHA')).toBeNull();
  await waitFor(() => expect(dialog.getByText('CNNEWNAM123SHA')).toBeInTheDocument());
});

it('shows a few of those on past filings first, and says when they could not be read', async () => {
  api.seen.mockResolvedValue(all(Array.from({ length: 8 }, (_, i) => seen({ name: `Maker ${i}` }))));
  const first = show();
  expect(await screen.findAllByRole('button', { name: /^Add Maker/ })).toHaveLength(5);
  press('Show all 8');
  expect(screen.getAllByRole('button', { name: /^Add Maker/ })).toHaveLength(8);
  first.unmount();
  api.seen.mockRejectedValue(new Error('offline'));
  show();
  expect(await screen.findByText(/could not look through the past filings/)).toBeInTheDocument();
  expect(screen.getByText(S.name)).toBeInTheDocument();
});

it('a viewer reads it and changes nothing', async () => {
  api.seen.mockResolvedValue(all([seen()]));
  show('viewer');
  expect(await screen.findByText('Taiwan Bolt Co')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Add|Edit|Remove/ })).toBeNull();
});

it('says when more were found than are listed', async () => {
  api.seen.mockResolvedValue(all(Array.from({ length: 6 }, (_, i) => seen({ name: `Maker ${i}` })), 350));
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Show the latest 6 of 350' }));
  expect(screen.getByText(/^The latest 6 of 350/)).toBeInTheDocument();
});

it('says why there is no suggestion', async () => {
  api.suggest.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
  show();
  fireEvent.click(await screen.findByRole('button', { name: /^Edit/ }));
  expect(await screen.findByText('We could not work out a suggestion.')).toBeInTheDocument();
  press('Try again');
  expect(await screen.findByText(/We cannot suggest one from this/)).toBeInTheDocument();
  type(/^Country/, 'CA');
  expect(await screen.findByText(/we need the province/)).toBeInTheDocument();
  type(/^City/, '');
  expect(await screen.findByText(/We suggest one when/)).toBeInTheDocument();
});

it('says which ID entries use when that is not the suggested one', async () => {
  api.list.mockResolvedValue([{ ...S, mid: null, suggested: { mid: 'SEBER14STO', other: 'SEBERGST14STO' } }]);
  show();
  expect(await screen.findByText(/No manufacturer ID entered/)).toHaveTextContent('Suggested: SEBER14STO (entries sent from here use SEBERGST14STO)');
});
