import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuditPack } from '../AuditPack';

const api = vi.hoisted(() => ({ size: vi.fn(), download: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'owner' }));
const save = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ auditPacksApi: api }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: auth.role } }) }));
vi.mock('@/lib/saveFile', () => ({ saveFile: save }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const show = (of: Parameters<typeof AuditPack>[0]['of']) => {
  render(<QueryClientProvider client={new QueryClient()}><AuditPack of={of} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Audit pack' }));
};
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Download' }));
const size = { filings: 12, documents: 1, bytes: 2048, problem: null as string | null };
beforeEach(() => { vi.clearAllMocks(); auth.role = 'owner'; api.size.mockResolvedValue(size); api.download.mockResolvedValue({ blob: new Blob(['x']), filename: 'p.zip' }); });

it.each(['operator', 'viewer'])('is not offered to an %s', (role) => {
  auth.role = role;
  render(<QueryClientProvider client={new QueryClient()}><AuditPack of={{}} /></QueryClientProvider>);
  expect(screen.queryByRole('button')).toBeNull();
});

it('of a filing: says what is in it and saves it', async () => {
  show({ kind: 'abi_document', id: 'e1' });
  expect(screen.getByText(/can be Social Security numbers/)).toBeTruthy();
  press();
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.any(Blob), 'p.zip'));
  expect(api.download).toHaveBeenCalledWith({ kind: 'abi_document', id: 'e1' });
  expect(api.size).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('of a period: needs both days, says how much it is, and asks for those days', async () => {
  show({});
  press();
  expect(await screen.findByText('Choose the first and the last day.')).toBeTruthy();
  expect(api.download).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('First sent from'), { target: { value: '2026-03-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-31' } });
  expect(await screen.findByText(/12 filings and 1 document, about 2/)).toBeTruthy();
  press();
  await waitFor(() => expect(api.download).toHaveBeenCalledWith({ client: undefined, first: '2026-03-01', last: '2026-03-31' }));
});

it('of a client: all of it when no day is chosen', async () => {
  show({ client: 'c1' });
  expect(await screen.findByText(/Leave the days empty for all of them/)).toBeTruthy();
  press();
  await waitFor(() => expect(api.download).toHaveBeenCalledWith({ client: 'c1', first: undefined, last: undefined }));
});

it('too much: says so and does not start', async () => {
  api.size.mockResolvedValue({ ...size, problem: 'These are 900 filings, and one pack holds up to 500. Choose a shorter period.' });
  show({ client: 'c1' });
  await screen.findByText(/900 filings/);
  press();
  await waitFor(() => expect(screen.getAllByText(/900 filings/).length).toBeGreaterThan(1));
  expect(api.download).not.toHaveBeenCalled();
});

it('one that breaks off is not saved, and stays open to try again', async () => {
  api.download.mockRejectedValue(new Error('The download broke off'));
  show({ kind: 'filing', id: 'f1' });
  press();
  expect(await screen.findByText(/did not download whole/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
