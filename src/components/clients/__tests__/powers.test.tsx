import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Client, PowerOfAttorney } from '@/types/client';
import { ClientPowers } from '../ClientPowers';

const api = vi.hoisted(() => ({ powers: vi.fn(), addPower: vi.fn(), updatePower: vi.fn(), revokePower: vi.fn(), removePower: vi.fn(), addPowerFile: vi.fn(), powerFile: vi.fn(), removePowerFile: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/api/client', () => ({ clientsApi: api }));
vi.mock('sonner', () => ({ toast }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const CLIENT = { id: 'c1', version: 1, name: 'Acme Imports', legalForm: 'LLC' } as Client;
const power = (over: Partial<PowerOfAttorney> = {}): PowerOfAttorney => ({
  id: 'p1', version: 4, kind: 'GENERAL', scope: null, signerName: 'Ann Owner', signerTitle: 'President', signedOn: '2025-03-01', expiresOn: null, revokedOn: null, revokedNote: null,
  status: 'valid', lastDay: null, twoYearLimit: false, files: [{ id: 'f1', fileName: 'poa.pdf', size: 10, revocation: false }], ...over,
});
const refuse = (body: object) => Object.assign(new Error('refused'), { body });
const show = (role = 'admin', client = CLIENT) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClientPowers client={client} role={role} /></QueryClientProvider>,
);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const pdf = new File(['%PDF'], 'signed.pdf', { type: 'application/pdf' });

beforeEach(() => { vi.resetAllMocks(); api.powers.mockResolvedValue({ powers: [power()] }); });

describe('what is on file', () => {
  it('says how each one stands, in words', async () => {
    api.powers.mockResolvedValue({ powers: [
      power(), power({ id: 'p2', status: 'valid', lastDay: '2028-01-05' }), power({ id: 'p3', status: 'ending', lastDay: '2027-01-05', twoYearLimit: true }),
      power({ id: 'p4', status: 'expired', lastDay: '2026-01-05' }), power({ id: 'p5', status: 'revoked', revokedOn: '2026-02-05', kind: 'LIMITED', scope: 'Houston only' }),
    ] });
    show();
    for (const words of ['No end date', 'Valid until Jan 5, 2028', 'Ends Jan 5, 2027', 'Expired Jan 5, 2026', 'Revoked Feb 5, 2026', 'Limited: Houston only', 'From a partnership: two years at most.']) expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText('None of these is valid now.')).not.toBeInTheDocument();
    // A revoked one is not changed any more, and takes its letter.
    expect(screen.getAllByRole('button', { name: /^Edit / })).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Add the revocation letter' })).toBeInTheDocument();
  });

  it('says so when none is valid', async () => {
    api.powers.mockResolvedValue({ powers: [power({ status: 'expired', lastDay: '2026-01-05' })] });
    show();
    expect(await screen.findByText('None of these is valid now.')).toBeInTheDocument();
  });
  it('an empty list and a failed one are not the same', async () => {
    api.powers.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ powers: [] });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load the powers of attorney.');
    expect(screen.queryByText('None on file.')).not.toBeInTheDocument();
    press('Try again');
    expect(await screen.findByText('None on file.')).toBeInTheDocument();
  });

  it('asks for the legal form when it is not known', async () => {
    api.powers.mockResolvedValue({ powers: [power({ status: 'unsure' })] });
    show('admin', { ...CLIENT, legalForm: null });
    expect(await screen.findByText(/Choose the client's legal form above/)).toBeInTheDocument();
    expect(screen.getByText('May have expired')).toBeInTheDocument();
    expect(screen.getByText('None of these is known to be valid now.')).toBeInTheDocument();
  });

  it('a viewer reads, an operator does not revoke or remove', async () => {
    const { unmount } = show('viewer');
    expect(await screen.findByText('poa.pdf')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toEqual([]);
    unmount();
    show('operator');
    expect(await screen.findByRole('button', { name: 'Download poa.pdf' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /revoked|Remove/ })).not.toBeInTheDocument();
  });
});

describe('adding one', () => {
  const open = async () => { show(); fireEvent.click(await screen.findByRole('button', { name: 'Add a power of attorney' })); };

  it('saves the details and then the file', async () => {
    api.addPower.mockResolvedValue({ power: power({ id: 'p9' }) }); api.addPowerFile.mockResolvedValue({ power: power() });
    await open();
    type(/^Signed by/, 'Ann Owner'); type(/^Date signed/, '2025-03-01');
    fireEvent.change(screen.getByLabelText('Signed document'), { target: { files: [pdf] } });
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.addPower).toHaveBeenCalledWith('c1', expect.any(String), expect.anything(), { kind: 'GENERAL', scope: '', signerName: 'Ann Owner', signerTitle: '', signedOn: '2025-03-01', expiresOn: '' });
    expect(api.addPowerFile).toHaveBeenCalledWith('c1', 'p9', pdf);
    expect(api.powers.mock.calls.length).toBeGreaterThan(1);
  });

  it('when only the file fails it says so, and trying again does not add a second one', async () => {
    api.addPower.mockResolvedValue({ power: power({ id: 'p9', version: 1 }) }); api.updatePower.mockResolvedValue({ power: power({ id: 'p9', version: 1 }) });
    api.addPowerFile.mockRejectedValueOnce(refuse({ error: 'This file is over the 10 MB limit.' })).mockResolvedValue({ power: power() });
    await open();
    fireEvent.change(screen.getByLabelText('Signed document'), { target: { files: [pdf] } });
    press('Add');
    expect(await screen.findByText('The details are saved, but the file was not added. This file is over the 10 MB limit.')).toBeInTheDocument();
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.addPower).toHaveBeenCalledTimes(1);
    expect(api.updatePower).toHaveBeenCalledWith('c1', 'p9', expect.objectContaining({ version: 1 }), expect.anything());
  });

  it('marks what is wrong and keeps what was typed; after a lost answer it is the same one', async () => {
    api.addPower.mockRejectedValueOnce(refuse({ code: 'INVALID', issues: [{ field: 'power.signedOn', message: 'This date is in the future.' }] })).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ power: power() });
    await open();
    type(/^Signed by/, 'Ann');
    press('Add');
    expect(await screen.findByText('This date is in the future.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Signed by/)).toHaveValue('Ann');
    press('Add');
    expect(await screen.findByText('Not saved. Check your connection and try again.')).toBeInTheDocument();
    press('Add');
    await waitFor(() => expect(api.addPower).toHaveBeenCalledTimes(3));
    expect(new Set(api.addPower.mock.calls.map((c) => c[1])).size).toBe(1);
  });

  it('a half-typed end date is not saved as no end date', async () => {
    await open();
    const end = screen.getByLabelText(/^End date/) as HTMLInputElement;
    Object.defineProperty(end, 'validity', { value: { badInput: true } });
    press('Add');
    expect(await screen.findByText('Not saved. Finish the date you started, or clear it.')).toHaveFocus();
    expect(api.addPower).not.toHaveBeenCalled();
  });

  it('offline it fails and says so, and can be closed', async () => {
    await open();
    onlineManager.setOnline(false);
    try {
      api.addPower.mockRejectedValue(new Error('offline'));
      press('Add');
      expect(await screen.findByText('Not saved. Check your connection and try again.')).toHaveFocus();
      press('Cancel');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally { onlineManager.setOnline(true); }
  });

  it('asks what a limited one covers', async () => {
    await open();
    expect(screen.queryByLabelText(/^What it covers/)).not.toBeInTheDocument();
    type(/^Covers/, 'LIMITED');
    expect(screen.getByLabelText(/^What it covers/)).toBeInTheDocument();
  });
});

describe('later', () => {
  it('a correction starts from what is on file', async () => {
    api.updatePower.mockResolvedValue({ power: power() });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Edit / }));
    type(/^End date/, '2027-01-01');
    press('Save changes');
    await waitFor(() => expect(api.updatePower).toHaveBeenCalledWith('c1', 'p1', expect.objectContaining({ version: 4 }), expect.objectContaining({ signerName: 'Ann Owner', expiresOn: '2027-01-01' })));
  });

  it('revoking says that CBP is not told', async () => {
    api.revokePower.mockResolvedValue({ power: power() });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Mark as revoked: / }));
    expect(screen.getByRole('dialog')).toHaveTextContent('It does not tell CBP');
    type(/^Date revoked/, '2026-12-01');
    press('Mark as revoked');
    await waitFor(() => expect(api.revokePower).toHaveBeenCalledWith('c1', 'p1', { version: 4, revokedOn: '2026-12-01', note: '' }));
  });

  it('a file for a revoked one is a letter only when they say so', async () => {
    api.powers.mockResolvedValue({ powers: [power({ status: 'revoked', revokedOn: '2026-02-05' })] });
    api.addPowerFile.mockResolvedValue({ power: power() });
    show();
    for (const [name, letter] of [['Add the revocation letter', true], ['Add a file', false]] as const) {
      fireEvent.click(await screen.findByRole('button', { name }));
      fireEvent.change(screen.getByLabelText(/^File for General/), { target: { files: [pdf] } });
      await waitFor(() => expect(api.addPowerFile).toHaveBeenLastCalledWith('c1', 'p1', pdf, letter));
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
    }
  });

  it('removed already counts as removed', async () => {
    api.removePower.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Remove General/ }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('removing a file or the whole record asks first', async () => {
    api.removePowerFile.mockResolvedValue({ power: power() }); api.removePower.mockRejectedValue(new Error('offline'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove poa.pdf' }));
    expect(api.removePowerFile).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.removePowerFile).toHaveBeenCalledWith('c1', 'p1', 'f1'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    press(/^Remove General/);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('hidden from your team, not erased');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not removed. Check your connection and try again.'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('a file that cannot be downloaded says so', async () => {
    api.powerFile.mockRejectedValue(new Error('gone'));
    show('operator');
    fireEvent.click(await screen.findByRole('button', { name: 'Download poa.pdf' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The file could not be downloaded.'));
  });
});
