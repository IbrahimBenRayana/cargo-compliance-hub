import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { Client, ClientRow } from '@/types/client';
import ClientPage from '@/pages/ClientPage';
import ClientsPage from '@/pages/ClientsPage';

const api = vi.hoisted(() => ({ search: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), archive: vi.fn(), restore: vi.fn() }));
const powers = vi.hoisted(() => ({ name: 'powers', list: vi.fn() }));
const bonds = vi.hoisted(() => ({ name: 'bonds', list: vi.fn() }));
const suppliers = vi.hoisted(() => ({ name: 'suppliers', list: vi.fn(), seen: vi.fn() }));
const checks = vi.hoisted(() => ({ name: 'checks', list: vi.fn() }));
const auth = vi.hoisted(() => ({ role: 'operator', on: true, statements: false }));
vi.mock('@/api/client', () => ({ clientsApi: api, powersApi: powers, importerChecksApi: checks, bondsApi: bonds, suppliersApi: suppliers }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: auth.role, features: { clientFiles: auth.on, cbpStatements: auth.statements } } }) }));

const CLIENT: Client = {
  id: 'c1', version: 3, name: 'Acme Imports', legalForm: 'LLC', archivedAt: null, notes: null, address1: '1 Main St', address2: null, city: 'Austin', state: 'TX', postalCode: '78701', country: 'US',
  nonResident: false, residentAgent: null, paymentType: '7', payerUnitNumber: '••••56', form5106OnFile: true, form5106Date: '2026-03-01',
  achMethod: 'DEBIT', pmsEnrolled: true, statementBranch: 'A1', achRefundSetUp: null, brokerPaysStatements: false,
  numbers: [{ id: 'n1', number: '12-3456789', numberType: 'EI', nameOnFile: 'ACME', isMain: true }, { id: 'n2', number: '260101-12345', numberType: 'ANI', nameOnFile: null, isMain: false }],
  contacts: [{ id: 'k1', name: 'Ann', role: null, email: 'ann@example.test', phone: null }],
};
const row = (over: Partial<ClientRow> = {}): ClientRow => ({ id: 'c1', name: 'Acme Imports', legalForm: 'LLC', archivedAt: null, city: 'Austin', state: 'TX', country: 'US', number: '12-3456789', numberCount: 2, contact: { name: 'Ann', email: 'ann@example.test', phone: null }, ...over });
const page = (data: ClientRow[], counts = { active: data.length, archived: 0 }) => ({ data, counts, pagination: { page: 1, pageSize: 25, total: data.length, totalPages: 1 } });
const refuse = (status: number, body: object) => Object.assign(new Error('refused'), { status, body });

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

let where = '';
let queries: QueryClient;
function Where() { const l = useLocation(); where = l.pathname + l.search; return null; }
function show(url: string) {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queries}>
      <MemoryRouter initialEntries={[url]}>
        <Where />
        <Routes><Route path="/clients" element={<ClientsPage />} /><Route path="/clients/new" element={<ClientPage />} /><Route path="/clients/:id" element={<ClientPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const type = (label: string | RegExp, value: string, nth = 0) => fireEvent.change(screen.getAllByLabelText(label)[nth], { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]);
const value = (label: string | RegExp, nth = 0) => (screen.getAllByLabelText(label)[nth] as HTMLInputElement).value;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(auth, { role: 'operator', on: true, statements: false });
  api.search.mockResolvedValue(page([row()]));
  api.get.mockResolvedValue({ client: CLIENT });
  powers.list.mockResolvedValue([]);
  checks.list.mockResolvedValue([]);
  bonds.list.mockResolvedValue([]);
  suppliers.list.mockResolvedValue([]);
  suppliers.seen.mockResolvedValue({ seen: [], unsaved: 0 });
});

describe('the list', () => {
  it('finds a client by number without putting the number in the address', async () => {
    show('/clients');
    expect(await screen.findByRole('link', { name: 'Acme Imports' })).toHaveAttribute('href', '/clients/c1');
    expect(screen.getAllByText('+1 more').length).toBeGreaterThan(0);
    api.search.mockResolvedValue(page([], { active: 0, archived: 2 }));
    type('Search clients', '123-45-6789');
    expect(await screen.findByText('No active client has this name or number.')).toBeInTheDocument();
    expect(screen.getByText('2 archived clients match.')).toBeInTheDocument();
    expect(api.search).toHaveBeenLastCalledWith({ search: '123-45-6789', status: 'active', page: 1 });
    expect(where).toBe('/clients');
  });

  it('says so when there are none, and when they could not be loaded', async () => {
    api.search.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(page([]));
    show('/clients');
    expect(await screen.findByText('We could not load your clients.')).toBeInTheDocument();
    press('Try again');
    expect(await screen.findByText('No clients yet.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New client' })).toHaveLength(2);
  });

  it('a viewer cannot add one, and nobody sees the pages while they are off', async () => {
    auth.role = 'viewer';
    show('/clients').unmount();
    const first = show('/clients');
    await screen.findByRole('link', { name: 'Acme Imports' });
    expect(screen.queryByRole('link', { name: 'New client' })).toBeNull();
    first.unmount();
    vi.clearAllMocks();
    auth.on = false;
    show('/clients').unmount(); show('/clients/c1');
    expect(screen.queryByText('Clients')).toBeNull();
    expect(api.search).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
  });
});

it('a reminder about a power of attorney leads to that part of the page', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  show('/clients/c1').unmount();
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  show('/clients/c1#powers');
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
  expect(within(scroll.mock.contexts[0] as HTMLElement).getByText('Powers of attorney')).toBeInTheDocument();
});

describe('adding a client', () => {
  it('sends what was entered, without the rows left empty, and opens the new client', async () => {
    api.create.mockResolvedValue({ client: { ...CLIENT, id: 'c9', name: 'New Co' } });
    show('/clients/new');
    type(/^Name \(required\)/, ' New Co ');
    // Nine digits alone can be either; for a person or an unknown legal form that must be said.
    type('Importer number', '123456789');
    expect(screen.queryByText('IRS number (EIN)')).toBeNull();
    type('Importer number', '12-3456789');
    expect(screen.getByText('IRS number (EIN)')).toBeInTheDocument();
    press('Add a number'); press('Add a contact'); press('Add a contact');
    type('Contact name', 'Bob', 1);
    press('Add client');
    await waitFor(() => expect(where).toBe('/clients/c9'));
    expect(api.create.mock.calls[0][2]).toMatchObject({
      name: 'New Co', country: 'US', city: null, form5106OnFile: null,
      numbers: [{ number: '12-3456789', nameOnFile: null, isMain: true }], contacts: [{ name: 'Bob', role: null, email: null, phone: null }],
    });
  });

  it('a number another client has is marked on its own row, with a way to that client', async () => {
    api.create.mockRejectedValue(refuse(409, { code: 'NUMBER_TAKEN', error: 'First already has the importer number ••-•••6789.', index: 0, client: { id: 'c2', name: 'First' } }));
    show('/clients/new');
    press('Add a number');
    type('Importer number', '12-3456789', 1);
    press('Add client');
    expect(await screen.findByRole('link', { name: 'Open First' })).toHaveAttribute('href', '/clients/c2');
    const boxes = screen.getAllByLabelText('Importer number');
    expect(boxes.map((b) => b.getAttribute('aria-invalid'))).toEqual(['false', 'true']);
    expect(boxes[1]).toHaveAccessibleDescription('First already has this number.');
  });

  it('a save whose answer got lost is tried again as the same client', async () => {
    api.create.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ client: { ...CLIENT, id: 'c9' } });
    show('/clients/new');
    type(/^Name \(required\)/, 'New Co');
    press('Add client');
    await screen.findByRole('alert');
    press('Add client');
    await waitFor(() => expect(where).toBe('/clients/c9'));
    const [first, second] = api.create.mock.calls;
    expect(second[0]).toBe(first[0]);
    expect(second[1].editor).toBe(first[1].editor);
  });

  it('what was typed is still there after following a link, until it is saved or dropped', async () => {
    show('/clients/new');
    type(/^Name \(required\)/, 'Half done');
    fireEvent.click(screen.getByRole('link', { name: 'Clients' }));
    fireEvent.click((await screen.findAllByRole('link', { name: 'New client' }))[0]);
    expect(value(/^Name \(required\)/)).toBe('Half done');
    press('Drop them');
    expect(value(/^Name \(required\)/)).toBe('');
    expect(screen.queryByText(/unsaved changes from before/)).toBeNull();
    // Saved: nothing comes back.
    type(/^Name \(required\)/, 'Done');
    api.create.mockResolvedValue({ client: { ...CLIENT, id: 'c9' } });
    press('Add client');
    await waitFor(() => expect(where).toBe('/clients/c9'));
    fireEvent.click(await screen.findByRole('link', { name: 'Clients' }));
    fireEvent.click((await screen.findAllByRole('link', { name: 'New client' }))[0]);
    expect(value(/^Name \(required\)/)).toBe('');
  });

  it.each([true, false])('leaving while it is being saved: saved is %s', async (works) => {
    let finish = () => {};
    api.create.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => (works ? resolve({ client: { ...CLIENT, id: 'c9', name: 'First Co' } }) : reject(new Error('offline')));
    }));
    show('/clients/new');
    type(/^Name \(required\)/, 'First Co');
    press('Add client');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('link', { name: 'Clients' }));
    await act(async () => finish());
    // Nobody is pulled away from where they went.
    expect(where).toBe('/clients');
    fireEvent.click((await screen.findAllByRole('link', { name: 'New client' }))[0]);
    expect(value(/^Name \(required\)/)).toBe(works ? '' : 'First Co');
    // A second client is a second client, never the first one written over.
    type(/^Name \(required\)/, 'Second Co');
    api.create.mockResolvedValue({ client: { ...CLIENT, id: 'c10' } });
    press('Add client');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
    expect(api.create.mock.calls[1][0] === api.create.mock.calls[0][0]).toBe(!works);
  });

  it('a field the server refuses is marked, and everything typed stays', async () => {
    api.create.mockRejectedValue(refuse(422, { code: 'INVALID', error: 'x', issues: [{ field: 'contacts.0.email', message: 'This is not an email address.' }, { field: 'name', message: 'Enter the name.' }] }));
    show('/clients/new');
    press('Add a contact'); press('Add a contact');
    type('Email', 'nope', 1);
    press('Add client');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved. Check the fields marked below.');
    expect(screen.getAllByLabelText('Email')[1]).toHaveAccessibleDescription('This is not an email address.');
    expect(screen.getByLabelText(/^Name \(required\)/)).toHaveAccessibleDescription('Enter the name.');
    expect(value('Email', 1)).toBe('nope');
  });
});

describe('the payer unit number and how statements are paid', () => {
  it('an operator sees the number as ••••56, cannot change it, and the save sends it back as it came', async () => {
    api.update.mockResolvedValue({ client: { ...CLIENT, version: 4, city: 'Boston' } });
    show('/clients/c1');
    await waitFor(() => expect(value('Payer unit number')).toBe('••••56'));
    expect(screen.getByLabelText('Payer unit number')).toBeDisabled();
    expect(screen.getByLabelText('Payer unit number')).toHaveAccessibleDescription('Only an owner or admin changes it.');
    type('City', 'Boston');
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][2].payerUnitNumber).toBe('••••56');
  });

  it('an admin types a new one to change it', async () => {
    auth.role = 'admin';
    api.update.mockResolvedValue({ client: { ...CLIENT, version: 4, payerUnitNumber: '••••17' } });
    show('/clients/c1');
    await waitFor(() => expect(value('Payer unit number')).toBe('••••56'));
    expect(screen.getByLabelText('Payer unit number')).toHaveAccessibleDescription('Type a new one to change it.');
    type('Payer unit number', '904417');
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][2].payerUnitNumber).toBe('904417');
  });

  it('while statements are off, the form neither shows nor sends how they are paid', async () => {
    api.update.mockResolvedValue({ client: { ...CLIENT, version: 4 } });
    show('/clients/c1');
    await waitFor(() => expect(value('City')).toBe('Austin'));
    expect(screen.queryByLabelText('ACH payment')).toBeNull();
    type('City', 'Boston');
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    for (const k of ['achMethod', 'pmsEnrolled', 'statementBranch', 'achRefundSetUp', 'brokerPaysStatements']) expect(api.update.mock.calls[0][2]).not.toHaveProperty(k);
  });

  it('with statements on, they are shown and saved, and a wrong one is marked', async () => {
    auth.statements = true;
    api.update.mockRejectedValue(refuse(422, { code: 'INVALID', error: 'x', issues: [{ field: 'client.statementBranch', message: 'A statement branch has 2 letters or digits.' }] }));
    show('/clients/c1');
    await waitFor(() => expect(value('ACH payment')).toBe('DEBIT'));
    expect(value('Statement branch')).toBe('A1');
    type('ACH payment', 'CREDIT');
    type('Statement branch', 'b2');
    type('Refunds by ACH set up', 'yes');
    fireEvent.click(screen.getByLabelText(/We pay this client’s statements/));
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][2]).toMatchObject({ achMethod: 'CREDIT', pmsEnrolled: true, statementBranch: 'B2', achRefundSetUp: true, brokerPaysStatements: true });
    expect(await screen.findByLabelText('Statement branch')).toHaveAccessibleDescription('A statement branch has 2 letters or digits.');
  });
});

describe('changing a client', () => {
  it('saves with the version it opened, and is then the saved client', async () => {
    api.update.mockResolvedValue({ client: { ...CLIENT, version: 4, city: 'Boston' } });
    show('/clients/c1');
    await screen.findByRole('heading', { name: 'Acme Imports' });
    expect(screen.getAllByRole('button', { name: 'Save changes' })[1]).toBeDisabled();
    type('City', 'Boston');
    fireEvent.click(screen.getByRole('button', { name: 'Remove importer number 1' }));
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    // The main number was removed, so the one left is the main one.
    expect(api.update).toHaveBeenCalledWith('c1', expect.objectContaining({ version: 3 }), expect.objectContaining({ city: 'Boston', numbers: [{ id: 'n2', number: '260101-12345', nameOnFile: null, isMain: true }], form5106Date: '2026-03-01' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Save changes' })[1]).toBeDisabled());
    expect(value('City')).toBe('Boston');
  });

  it('somebody else saved first: nothing is lost until I say so', async () => {
    api.update.mockRejectedValue(refuse(409, { code: 'STALE_VERSION', error: 'Not saved. This was changed somewhere else.' }));
    show('/clients/c1');
    await screen.findByRole('heading', { name: 'Acme Imports' });
    type('City', 'Boston');
    // A newer version arrives in the background while I type.
    act(() => { queries.setQueryData(['clients', 'c1'], { ...CLIENT, version: 4, city: 'Chicago' }); });
    expect(value('City')).toBe('Boston');
    press('Save changes');
    await screen.findByRole('alert');
    expect(api.update.mock.calls[0][1].version).toBe(3);
    expect(value('City')).toBe('Boston');
    // Without a connection nothing is dropped.
    api.get.mockRejectedValueOnce(new Error('offline'));
    press('Drop my changes and show the latest');
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(value('City')).toBe('Boston');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    api.get.mockResolvedValue({ client: { ...CLIENT, version: 4, city: 'Chicago' } });
    press('Drop my changes and show the latest');
    await waitFor(() => expect(value('City')).toBe('Chicago'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('archiving keeps what is being typed, and does not hide that somebody else saved', async () => {
    api.archive.mockResolvedValue({ client: { ...CLIENT, version: 5, archivedAt: '2026-12-28T00:00:00Z', city: 'Chicago' } });
    api.update.mockRejectedValue(refuse(409, { code: 'STALE_VERSION', error: 'Not saved.' }));
    show('/clients/c1');
    await screen.findByRole('heading', { name: 'Acme Imports' });
    type('City', 'Boston');
    press('Archive');
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument();
    expect(value('City')).toBe('Boston');
    press('Save changes');
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0][1].version).toBe(3);
  });

  it('a viewer reads it and changes nothing', async () => {
    auth.role = 'viewer';
    show('/clients/c1');
    await screen.findByRole('heading', { name: 'Acme Imports' });
    expect(screen.getByLabelText('City')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Save|Archive|Add|Remove/ })).toBeNull();
  });
});
