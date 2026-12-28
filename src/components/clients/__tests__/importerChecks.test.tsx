import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Client, ImporterCheck } from '@/types/client';
import { ImporterChecks } from '../ImporterChecks';

const api = vi.hoisted(() => ({ name: 'checks', list: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn(), addFile: vi.fn(), file: vi.fn(), removeFile: vi.fn() }));
vi.mock('@/api/client', () => ({ importerChecksApi: api }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const CLIENT = { id: 'c1', version: 1, name: 'Acme Imports', nonResident: false, legalForm: 'LLC' } as Client;
const check = (over: Partial<ImporterCheck> = {}): ImporterCheck => ({
  id: 'k1', version: 2, checkedOn: '2026-12-01', checkedBy: 'Ann Broker', result: 'QUALIFIES', basis: 'OWNERSHIP', records: ['FORMATION', 'OTHER'], otherRecords: 'Site visit', note: null, nextCheckOn: null,
  correctedOn: null, keepUntil: '2031-12-01', status: 'qualifies', files: [{ id: 'f1', fileName: 'charter.pdf', size: 10 }], ...over,
});
const show = (role = 'admin', client = CLIENT) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ImporterChecks client={client} user={{ role, firstName: 'Bo', lastName: 'Broker' }} /></QueryClientProvider>,
);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => { vi.resetAllMocks(); api.list.mockResolvedValue([check()]); });

describe('what is on file', () => {
  it('says what was found, by whom, from what, and until when to keep it', async () => {
    show();
    for (const words of ['Company: at least 51% owned by U.S. citizens or permanent residents', 'Checked Dec 1, 2026 by Ann Broker', 'Looked at: company registration or charter, Site visit', 'Keep these records until at least Dec 1, 2031', 'Found to qualify', 'charter.pdf', /your own finding: we do not check it, and CBP is not told/]) expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it('only the latest check counts, an old one is an earlier check', async () => {
    api.list.mockResolvedValue([check({ status: 'not_proven', result: 'NOT_PROVEN', basis: null, note: 'No share ledger' }), check({ id: 'k2', checkedOn: '2025-12-01' })]);
    show();
    expect(await screen.findByText('Not proven')).toBeInTheDocument();
    expect(screen.getByText('No share ledger')).toBeInTheDocument();
    expect(screen.getByText('Earlier check')).toBeInTheDocument();
    expect(screen.queryByText('Found to qualify')).not.toBeInTheDocument();
  });

  it('says when it is time to look again', async () => {
    api.list.mockResolvedValue([check({ status: 'due', nextCheckOn: '2026-12-20' })]);
    show();
    expect(await screen.findByText('Check again')).toBeInTheDocument();
    expect(screen.getByText('Check again on Dec 20, 2026')).toBeInTheDocument();
  });

  it('says when it was corrected', async () => {
    api.list.mockResolvedValue([check({ correctedOn: '2026-12-15' })]);
    show();
    expect(await screen.findByText('Checked Dec 1, 2026 by Ann Broker, corrected Dec 15, 2026')).toBeInTheDocument();
  });

  it.each([
    ['LLC', 'INDIVIDUAL', /for a person, but the legal form above is a company/], ['INDIVIDUAL', 'OWNERSHIP', /for a company, but the legal form above is a person/],
    ['SOLE_PROPRIETOR', 'INDIVIDUAL', null], [null, 'INDIVIDUAL', null], ['OTHER', 'PROPERTY', null], ['LLC', 'OWNERSHIP', null], ['LLC', null, null],
  ] as const)('compares it with the legal form: %s, %s', async (legalForm, basis, words) => {
    api.list.mockResolvedValue([check({ basis })]);
    show('admin', { ...CLIENT, legalForm });
    await screen.findByText(/^Checked/);
    if (words) expect(screen.getByText(words)).toBeInTheDocument();
    else expect(screen.queryByText(/legal form above/)).not.toBeInTheDocument();
  });

  it('points out a company marked as not established in the U.S., not a citizen abroad', async () => {
    const { unmount } = show('admin', { ...CLIENT, nonResident: true });
    expect(await screen.findByText(/marked above as not established in the United States/)).toBeInTheDocument();
    unmount();
    api.list.mockResolvedValue([check({ basis: 'INDIVIDUAL' })]);
    show('admin', { ...CLIENT, legalForm: 'INDIVIDUAL', nonResident: true });
    await screen.findByText('Person: U.S. citizen or permanent resident');
    expect(screen.queryByText(/marked above/)).not.toBeInTheDocument();
  });

  it('a viewer reads, an operator does not remove', async () => {
    const { unmount } = show('viewer');
    expect(await screen.findByText('charter.pdf')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toEqual([]);
    unmount();
    show('operator');
    expect(await screen.findByRole('button', { name: /^Correct the check of Dec 1, 2026/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
  });
});

describe('adding one', () => {
  const open = async () => { api.list.mockResolvedValue([]); show(); expect(await screen.findByText('Not checked yet.')).toBeInTheDocument(); press('Add a check'); };

  it('sends what was found and what was looked at', async () => {
    api.add.mockResolvedValue(check());
    await open();
    expect(screen.getByRole('dialog')).toHaveTextContent('it is not sent to CBP, and we do not check it');
    expect(screen.getByLabelText(/^Checked by/)).toHaveValue('Bo Broker');
    type(/^What you found/, 'QUALIFIES'); type(/^How it qualifies/, 'PROPERTY'); type(/^Date of the check/, '2026-12-01');
    expect(screen.getByText(/directly owns a significant amount of U.S. real property/)).toBeInTheDocument();
    for (const label of ['Property deeds or other titles', 'Bank statements', 'Bank statements', 'Something else']) fireEvent.click(screen.getByLabelText(label));
    type(/^What else/, 'Site visit');
    press('Add');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.add).toHaveBeenCalledWith('c1', expect.any(String), expect.anything(), { result: 'QUALIFIES', basis: 'PROPERTY', checkedBy: 'Bo Broker', checkedOn: '2026-12-01', records: ['PROPERTY', 'OTHER'], otherRecords: 'Site visit', note: '', nextCheckOn: '' });
  });

  it('marks what is wrong, also in the list of records', async () => {
    api.add.mockRejectedValue(Object.assign(new Error('refused'), { body: { code: 'INVALID', issues: [{ field: 'check.records', message: 'Choose what you looked at.' }, { field: 'check.result', message: 'Choose what you found.' }] } }));
    await open();
    press('Add');
    expect(await screen.findByText('Choose what you found.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /^What you looked at/ })).toHaveAccessibleDescription('Choose what you looked at.');
  });

  it('one that did not work out asks what is missing instead of how it qualifies', async () => {
    await open();
    type(/^What you found/, 'NOT_PROVEN');
    expect(screen.queryByLabelText(/^How it qualifies/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Why not, or what is missing (required)')).toBeInTheDocument();
  });
});

it('a correction starts from what is on file, and says when a new check is right', async () => {
  api.update.mockResolvedValue(check());
  show();
  fireEvent.click(await screen.findByRole('button', { name: /^Correct/ }));
  expect(screen.getByRole('dialog')).toHaveTextContent('If something changed since, add a new check instead.');
  type(/^Note/, 'Typo fixed');
  press('Save changes');
  await waitFor(() => expect(api.update).toHaveBeenCalledWith('c1', 'k1', expect.objectContaining({ version: 2 }), expect.objectContaining({ records: ['FORMATION', 'OTHER'], otherRecords: 'Site visit', note: 'Typo fixed' })));
});

it('removing one asks first', async () => {
  api.remove.mockResolvedValue({ removed: true });
  show();
  fireEvent.click(await screen.findByRole('button', { name: /^Remove the check/ }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('hidden from your team, not erased');
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.remove).toHaveBeenCalledWith('c1', 'k1'));
});
