import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Bond, Client } from '@/types/client';
import { ClientBonds } from '../ClientBonds';

const api = vi.hoisted(() => ({ name: 'bonds', list: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn(), addFile: vi.fn(), file: vi.fn(), removeFile: vi.fn() }));
vi.mock('@/api/client', () => ({ bondsApi: api }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const number = (id: string, n: string) => ({ id, number: n, numberType: 'EI' as const, nameOnFile: null, isMain: true });
const CLIENT = { id: 'c1', version: 1, name: 'Acme Imports', numbers: [number('n1', '12-3456789')] } as Client;
const bond = (over: Partial<Bond> = {}): Bond => ({
  id: 'b1', version: 3, numberId: 'n1', type: 'CONTINUOUS', activity: '1', suretyCode: '036', bondNumber: '25A000123', amount: 50000, effectiveOn: '2025-03-01', terminatedOn: null, usedFor: null, status: 'active', files: [], ...over,
});
const show = (role = 'admin', client = CLIENT) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClientBonds client={client} role={role} /></QueryClientProvider>,
);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => { vi.resetAllMocks(); api.list.mockResolvedValue([bond()]); });

describe('what is on file', () => {
  it('says how each one stands, in words', async () => {
    api.list.mockResolvedValue([
      bond(), bond({ id: 'b2', activity: '16', status: 'ending', terminatedOn: '2027-01-05' }), bond({ id: 'b3', status: 'upcoming', effectiveOn: '2027-02-01' }),
      bond({ id: 'b4', type: 'SINGLE', status: 'single', amount: 1250000, usedFor: 'MAEU123' }), bond({ id: 'b5', status: 'ended', terminatedOn: '2026-01-05' }),
    ]);
    show();
    for (const words of ['Active', 'Ends Jan 5, 2027', 'Starts Feb 1, 2027', 'One shipment only', 'Ended Jan 5, 2026', '$1,250,000 single transaction', 'Used for MAEU123']) expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getAllByText('12-3456789')).toHaveLength(5);
    expect(screen.queryByText(/Two continuous bonds|None of these/)).not.toBeInTheDocument();
  });

  it('points out two in force for the same number and purpose', async () => {
    api.list.mockResolvedValue([bond(), bond({ id: 'b2', status: 'ending', terminatedOn: '2027-01-05' })]);
    show();
    expect(await screen.findByText(/Two continuous bonds here/)).toBeInTheDocument();
  });
  it('and not two for different numbers', async () => {
    api.list.mockResolvedValue([bond(), bond({ id: 'b2', numberId: 'n2' })]);
    show();
    expect(await screen.findAllByText('Active')).toHaveLength(2);
    expect(screen.queryByText(/Two continuous bonds here/)).not.toBeInTheDocument();
  });

  it("says when the amount is below CBP's usual lowest, and when none can be used", async () => {
    api.list.mockResolvedValue([bond({ amount: 40000 })]);
    const { unmount } = show();
    expect(await screen.findByText("CBP's usual lowest amount for this kind is $50,000.")).toBeInTheDocument();
    unmount();
    api.list.mockResolvedValue([bond({ status: 'ended', terminatedOn: '2026-01-05' })]);
    show();
    expect(await screen.findByText('None of these can be used now.')).toBeInTheDocument();
  });

  it('says that the importer number is gone, and asks for one again', async () => {
    api.list.mockResolvedValue([bond({ numberId: null })]);
    show();
    expect(await screen.findByText(/its importer number was removed from this client/)).toBeInTheDocument();
    press(/^Edit/);
    expect(screen.getByLabelText(/^Importer number/)).toHaveValue('');
    // It can still be ended without one.
    api.update.mockResolvedValue(bond());
    type(/^Terminated on/, '2027-01-31');
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalledWith('c1', 'b1', expect.anything(), expect.objectContaining({ numberId: null, terminatedOn: '2027-01-31' })));
  });

  it('does not say that of a number a colleague just added', async () => {
    api.list.mockResolvedValue([bond({ numberId: 'n9' })]);
    show();
    expect(await screen.findByText(/for a number added since you opened this page/)).toBeInTheDocument();
  });

  it('one that has yet to start also says when it ends', async () => {
    api.list.mockResolvedValue([bond({ status: 'upcoming', effectiveOn: '2027-02-01', terminatedOn: '2027-03-01' })]);
    show();
    expect(await screen.findByText(/from Feb 1, 2027 to Mar 1, 2027/)).toBeInTheDocument();
  });

  it('a viewer reads, an operator does not remove', async () => {
    const { unmount } = show('viewer');
    expect(await screen.findByText('$50,000 continuous')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toEqual([]);
    unmount();
    show('operator');
    expect(await screen.findByRole('button', { name: /^Edit the \$50,000 continuous bond/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });
});

describe('adding one', () => {
  it('sends the amount as it was typed, for the only importer number', async () => {
    api.add.mockResolvedValue(bond()); api.list.mockResolvedValue([]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a bond' }));
    expect(screen.getByText("CBP's usual lowest amount is $50,000.")).toBeInTheDocument();
    type(/^Amount in dollars/, '50,000'); type(/^Surety code/, '036'); type(/^In effect from/, '2025-03-01');
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.add).toHaveBeenCalledWith('c1', expect.any(String), expect.anything(), { numberId: 'n1', type: 'CONTINUOUS', activity: '1', suretyCode: '036', bondNumber: '', amount: '50,000', effectiveOn: '2025-03-01', terminatedOn: '', usedFor: '' });
  });

  it('with several numbers it asks which one', async () => {
    show('admin', { ...CLIENT, numbers: [number('n1', '12-3456789'), number('n2', '98-7654321')] });
    fireEvent.click(await screen.findByRole('button', { name: 'Add a bond' }));
    expect(screen.getByLabelText(/^Importer number/)).toHaveValue('');
  });

  it('a single one asks what it was for, not when it ends', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a bond' }));
    expect(screen.getByLabelText(/^Terminated on/)).toBeInTheDocument();
    type(/^Kind/, 'SINGLE');
    expect(screen.queryByLabelText(/^Terminated on/)).not.toBeInTheDocument();
    type(/^Used for/, 'MAEU123');
    type(/^Kind/, 'CONTINUOUS');
    press('Add');
    // What no longer shows is not sent.
    await waitFor(() => expect(api.add).toHaveBeenCalledWith('c1', expect.any(String), expect.anything(), expect.objectContaining({ usedFor: '' })));
  });

  it('needs an importer number on the client first', async () => {
    api.list.mockResolvedValue([]);
    show('admin', { ...CLIENT, numbers: [] });
    expect(await screen.findByText(/Add the number above and save it first/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a bond' })).not.toBeInTheDocument();
  });
});

it('ending one is a correction like any other', async () => {
  api.update.mockResolvedValue(bond());
  show();
  fireEvent.click(await screen.findByRole('button', { name: /^Edit/ }));
  type(/^Terminated on/, '2027-01-31');
  press('Save changes');
  await waitFor(() => expect(api.update).toHaveBeenCalledWith('c1', 'b1', expect.objectContaining({ version: 3 }), expect.objectContaining({ numberId: 'n1', amount: '50,000', terminatedOn: '2027-01-31' })));
});
