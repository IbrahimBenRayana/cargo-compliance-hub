import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ClientChange } from '@/types/client';
import ClientPage from '@/pages/ClientPage';
import { changeWords } from '../changeWords';

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), filings: vi.fn(), documents: vi.fn(), changes: vi.fn() }));
const records = vi.hoisted(() => (name: string) => ({ name, list: vi.fn().mockResolvedValue([]), file: vi.fn(), seen: vi.fn().mockResolvedValue({ seen: [], unsaved: 0 }) }));
const kinds = vi.hoisted(() => ({ suppliers: records('suppliers'), documents: { download: vi.fn() } }));
const auth = vi.hoisted(() => ({ role: 'operator' }));
vi.mock('@/api/client', () => ({ clientsApi: api, powersApi: records('powers'), importerChecksApi: records('checks'), bondsApi: records('bonds'), suppliersApi: kinds.suppliers, documentsApi: kinds.documents }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: auth.role, features: { clientFiles: true } } }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const CLIENT = { id: 'c1', version: 1, name: 'Acme Imports', legalForm: 'LLC', archivedAt: null, notes: null, address1: null, address2: null, city: null, state: null, postalCode: null, country: null, nonResident: false, residentAgent: null, paymentType: null, payerUnitNumber: null, form5106OnFile: null, form5106Date: null, numbers: [], contacts: [] };
const pageOf = (data: object[], total = data.length) => ({ data, pagination: { page: 1, pageSize: 20, total, totalPages: Math.max(1, Math.ceil(total / 20)) } });
const isf = { kind: 'isf', id: 'f1', type: 'ISF-10', ref: 'HBL001', bill: null, status: 'accepted', sent: '2026-12-03T17:00:00Z', created: '2026-12-01T17:00:00Z' };
const entry = { kind: 'entry', id: 'e1', type: '01', ref: null, bill: 'HBL002', status: 'REPLACEMENT_REJECTED', sent: null, created: '2026-11-20T17:00:00Z', chosen: { id: 'c2', name: 'Other Co' } };
const inbond = { kind: 'inbond', id: 'i1', type: '61', ref: '123456789', bill: null, status: 'AUTHORIZED', sent: null, created: '2026-11-19T17:00:00Z' };

let where = '';
function Where() { const l = useLocation(); where = l.pathname + l.search; return null; }
const show = (url: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[url]}><Where /><Routes><Route path="/clients/:id" element={<ClientPage />} /></Routes></MemoryRouter>
  </QueryClientProvider>,
);
beforeEach(() => {
  auth.role = 'operator';
  api.get.mockReset().mockResolvedValue({ client: CLIENT });
  api.update.mockReset();
  api.filings.mockReset().mockResolvedValue({ ...pageOf([isf, entry, inbond]), counts: { isf: 1, entry: 1, inbond: 1 } });
  api.documents.mockReset();
  api.changes.mockReset();
  kinds.suppliers.file.mockReset();
  kinds.documents.download.mockReset();
});

describe('views', () => {
  it('open by link, and keep what was typed in the details', async () => {
    show('/clients/c1');
    fireEvent.change(await screen.findByLabelText(/^Name \(required/), { target: { value: 'Acme Two' } });
    fireEvent.click(screen.getByRole('link', { name: 'Filings' }));
    expect(where).toBe('/clients/c1?view=filings');
    expect(await screen.findByRole('link', { name: 'HBL001' })).toHaveAttribute('href', '/shipments/f1');
    expect(screen.getByRole('link', { name: 'Filings' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText(/^Name \(required/)).not.toBeVisible();
    expect(screen.queryByRole('region', { name: 'Customs bonds' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Details' }));
    expect(screen.getByLabelText(/^Name \(required/)).toBeVisible();
    expect(screen.getByLabelText(/^Name \(required/)).toHaveValue('Acme Two');
  });

  it('a save refused from another view goes back to the boxes it is about', async () => {
    api.update.mockRejectedValue(Object.assign(new Error('x'), { status: 422, body: { code: 'INVALID', issues: [{ field: 'client.name', message: 'Too long.' }] } }));
    show('/clients/c1');
    fireEvent.change(await screen.findByLabelText(/^Name \(required/), { target: { value: 'Acme Two' } });
    fireEvent.click(screen.getByRole('link', { name: 'Filings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Too long.')).toBeVisible();
    expect(where).toBe('/clients/c1');
  });

  it('an unknown one is the details', async () => {
    show('/clients/c1?view=x');
    expect(await screen.findByLabelText(/^Name \(required/)).toBeVisible();
  });
});

describe('filings', () => {
  it('say what each is, how it stands, and which other client was chosen', async () => {
    show('/clients/c1?view=filings');
    const [first, second, third] = await screen.findAllByRole('listitem');
    expect(first).toHaveTextContent('HBL001ISF-10Sent Dec 3, 2026Accepted');
    expect(second).toHaveTextContent('No number yetEntry, type 01, bill HBL002');
    expect(second).toHaveTextContent('Started Nov 20, 2026Replacement rejected');
    expect(within(second).getByRole('link', { name: 'Other Co' })).toHaveAttribute('href', '/clients/c2');
    expect(within(third).getByRole('link')).toHaveAttribute('href', '/inbond/i1');
    expect(third).toHaveTextContent('In-bond, Immediate Transportation');
  });

  it('are asked for by kind and by page, from the first page again', async () => {
    api.filings.mockResolvedValue({ ...pageOf([isf], 45), counts: { isf: 41, entry: 4, inbond: 0 } });
    show('/clients/c1?view=filings');
    fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(api.filings).toHaveBeenLastCalledWith('c1', 2, undefined));
    fireEvent.click(screen.getByRole('button', { name: /^ISF/ }));
    await waitFor(() => expect(api.filings).toHaveBeenLastCalledWith('c1', 1, 'isf'));
    expect(screen.getByRole('button', { name: /^In-bonds/ })).toBeDisabled();
  });

  it('say so when there are none, and when they could not be loaded', async () => {
    api.filings.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ...pageOf([]), counts: { isf: 0, entry: 0, inbond: 0 } });
    show('/clients/c1?view=filings');
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load the filings.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No filings yet.')).toBeInTheDocument();
  });
});

describe('documents', () => {
  const bol = { id: 'd1', fileName: 'bol.pdf', size: 2048, documentType: 'bol', added: '2026-12-03T17:00:00Z', entity: 'filing', recordId: 'f1', about: 'HBL001' };
  const catalogue = { id: 'd2', fileName: 'catalogue.pdf', size: 3 * 1024 * 1024, documentType: 'supplier', added: '2026-12-02T17:00:00Z', entity: 'supplier', recordId: 's1', about: 'Maker' };

  it('say what each is on, and come from where they are kept', async () => {
    api.documents.mockResolvedValue(pageOf([bol, catalogue]));
    kinds.documents.download.mockRejectedValue(new Error());
    kinds.suppliers.file.mockRejectedValue(new Error());
    show('/clients/c1?view=documents');
    const [first, second] = await screen.findAllByRole('listitem');
    expect(first).toHaveTextContent('Bill of lading on ISF HBL001');
    expect(first).toHaveTextContent('Dec 3, 2026, 2 KB');
    expect(second).toHaveTextContent('Supplier: Maker');
    expect(second).toHaveTextContent('3.0 MB');
    fireEvent.click(screen.getByRole('button', { name: 'Download bol.pdf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download catalogue.pdf' }));
    await waitFor(() => expect(kinds.suppliers.file).toHaveBeenCalledWith('c1', 's1', 'd2'));
    expect(kinds.documents.download).toHaveBeenCalledWith('f1', 'd1');
  });

  it('a viewer cannot take the files of the client\'s own records', async () => {
    auth.role = 'viewer';
    api.documents.mockResolvedValue(pageOf([bol, catalogue]));
    show('/clients/c1?view=documents');
    expect(await screen.findByRole('button', { name: 'Download bol.pdf' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download catalogue.pdf' })).toBeNull();
  });
});

describe('changes', () => {
  const words = (action: string, details: ClientChange['details'] = {}) => changeWords({ id: 'x', at: '', by: null, action, details });

  it('say who, when and what', async () => {
    api.changes.mockResolvedValue(pageOf([{ id: 'a1', at: '2026-12-03T17:00:00Z', by: 'Ann Lee', action: 'client.updated', details: { name: 'Acme', changed: ['legalForm'] } }, { id: 'a2', at: '2026-12-02T17:00:00Z', by: null, action: 'client.created', details: { name: 'Acme' } }]));
    show('/clients/c1?view=changes');
    const [first, second] = await screen.findAllByRole('listitem');
    expect(first).toHaveTextContent('Client details changedLegal formAnn Lee, Dec 3, 2026');
    expect(second).toHaveTextContent('Client addedUnknown user');
  });

  it('are read again when the client is saved while they are open', async () => {
    api.changes.mockResolvedValue(pageOf([]));
    api.update.mockResolvedValue({ client: { ...CLIENT, version: 2, name: 'Acme Two' } });
    show('/clients/c1');
    fireEvent.change(await screen.findByLabelText(/^Name \(required/), { target: { value: 'Acme Two' } });
    fireEvent.click(screen.getByRole('link', { name: 'Changes' }));
    expect(await screen.findByText('No changes yet.')).toBeInTheDocument();
    api.changes.mockResolvedValue(pageOf([{ id: 'a1', at: '2026-12-03T17:00:00Z', by: 'Ann Lee', action: 'client.updated', details: { changed: ['name'] } }]));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Client details changed')).toBeInTheDocument();
  });

  it('are in words, with what stood there before', () => {
    expect(words('client.updated', { changed: ['numbers', 'contacts'], numbersAdded: ['••-•••6666'], numbersRemoved: ['••-•••6789'] })).toEqual({ title: 'Client details changed', lines: ['Importer numbers, Contacts', 'Importer number added: ••-•••6666', 'Importer number removed: ••-•••6789'] });
    expect(words('bond.updated', { changed: ['amount', 'terminatedOn', 'activity', 'numberId'], was: { amount: 50000, terminatedOn: null, activity: '16', numberId: 'n1' }, amount: 60000, suretyCode: '123', importerNumber: '••-•••6789' })).toEqual({
      title: 'Customs bond changed', lines: ['$60,000, surety 123, for ••-•••6789', 'Amount: was $50,000', 'End: was empty', 'What it is for: was ISF only', 'Importer number'],
    });
    expect(words('power_of_attorney.updated', { changed: ['expiresOn'], was: { expiresOn: '2026-03-01T00:00:00.000Z' }, signedOn: '2025-01-02' })).toEqual({ title: 'Power of attorney changed', lines: ['Signed Jan 2, 2025', 'Last day: was Mar 1, 2026'] });
    expect(words('importer_check.updated', { changed: ['records'], was: { records: ['BANK', 'FORMATION'] } }).lines).toEqual(['What was looked at: was bank statements, company registration or charter']);
    expect(words('supplier.file_added', { fileName: 'a.pdf' })).toEqual({ title: 'Supplier: file added', lines: ['a.pdf'] });
    expect(words('bond.number_corrected', { was: { importerNumber: '••-•••6789' }, importerNumber: '••-•••6666' })).toEqual({ title: 'Customs bond: importer number corrected', lines: ['Was ••-•••6789, now ••-•••6666'] });
    expect(words('bond.number_removed', { was: { importerNumber: '••-•••6789' } }).lines).toEqual(['Was ••-•••6789']);
    // One this screen does not know yet still reads.
    expect(words('supplier.somethingNew', { changed: ['newField'] })).toEqual({ title: 'Supplier somethingNew', lines: ['New field'] });
  });
});
