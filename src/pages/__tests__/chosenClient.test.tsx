/** Choosing a client in the wizards: what lands in the form, and what is saved. */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const auth = vi.hoisted(() => ({ role: 'operator' }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: () => false, useCurrentUser: () => ({ data: { role: auth.role, features: { clientFiles: true } } }) }));
vi.mock('@/components/wizard/SameBillNotice', () => ({ SameBillNotice: () => null }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};
import ShipmentWizard from '../ShipmentWizard';
import ABIDocumentWizard from '../ABIDocumentWizard';
import InbondWizard from '../InbondWizard';
import InbondDetailPage from '../InbondDetailPage';
import { TooltipProvider } from '@/components/ui/tooltip';

const client = {
  id: 'c1', version: 1, name: 'Acme Imports, Inc.', legalForm: 'CORPORATION', address1: '1 Main St', address2: null, city: 'Reno', state: 'NV', postalCode: '89501', country: 'US', paymentType: '7',
  numbers: [{ id: 'n1', number: '12-3456789', numberType: 'EI', nameOnFile: null, isMain: true }], contacts: [], archivedAt: null,
};
const bond = { id: 'b1', numberId: 'n1', type: 'CONTINUOUS', activity: '1', suretyCode: '036', status: 'active', files: [] };
let filing: Record<string, unknown>;
let entry: Record<string, unknown>;
let inbond: Record<string, unknown>;
const saves: Array<Record<string, any>> = [];
const answer = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  saves.length = 0;
  auth.role = 'operator';
  filing = { id: 'f1', version: 1, filingType: 'ISF-10', status: 'draft', cbpState: 'NOT_ON_FILE', masterBol: 'MAEU1', houseBol: 'HLCU1' };
  entry = { id: 'e1', version: 1, status: 'DRAFT', cbpState: 'NOT_ON_FILE', updatedAt: '2026-12-01T10:00:00.000Z', payload: { entryType: '01' } };
  inbond = { id: 'i1', version: 1, status: 'DRAFT', entryType: '61', payload: { entryType: '61', carrierCode: 'ABCD' }, clientId: null, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', events: [], history: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (path.endsWith('/inbond/i1/client')) {
      const body = JSON.parse(init.body as string);
      saves.push({ ...body, method: init.method });
      if (body.clientId === 'c2') return new Response(JSON.stringify({ error: 'Refused.' }), { status: 422, headers: { 'content-type': 'application/json' } });
      inbond = { ...inbond, clientId: body.clientId, version: 2 };
      return answer({ filing: inbond });
    }
    if (init.method === 'PATCH') {
      const body = JSON.parse(init.body as string);
      saves.push(body);
      return answer(path.includes('/inbond/') ? { filing: { ...inbond, ...body, version: 2 } } : path.includes('abi-documents') ? { data: { ...entry, version: 2 } } : { ...filing, version: 2 });
    }
    if (path.endsWith('/clients/search')) return answer({ data: [{ id: 'c1', name: client.name, number: '12-3456789' }, { id: 'c2', name: 'Other Co', number: '98-7654321' }], counts: { active: 2, archived: 0 }, pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 } });
    if (path.endsWith('/clients/c1')) return answer({ client });
    if (path.endsWith('/clients/c2')) return answer({ client: { ...client, id: 'c2', name: 'Other Co', paymentType: null, numbers: [{ ...client.numbers[0], id: 'n2', number: '98-7654321' }] } });
    if (path.endsWith('/clients/c2/bonds')) return answer({ bonds: [] });
    if (path.endsWith('/clients/c1/bonds')) return answer({ bonds: [bond] });
    if (path.endsWith('/abi-documents/e1')) return answer({ data: entry });
    if (path.endsWith('/inbond/i1')) return answer({ filing: inbond });
    if (path.endsWith('/filings/f1')) return answer(filing);
    return answer({});
  }));
});

const open = (path: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/shipments/:id/edit" element={<ShipmentWizard />} />
        <Route path="/abi-documents/:id/edit" element={<ABIDocumentWizard />} />
        <Route path="/inbond/:id/edit" element={<InbondWizard />} />
        <Route path="/inbond/:id" element={<TooltipProvider><InbondDetailPage /></TooltipProvider>} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const choose = async () => {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Client' }));
  fireEvent.click(await screen.findByRole('option', { name: /Acme/ }));
};
const saved = async () => { await waitFor(() => expect(saves.length).toBeGreaterThan(0), { timeout: 4000 }); return saves.at(-1)!; };

it('on an ISF: fills importer and consignee, saves the client, and Remove clears only the client', async () => {
  open('/shipments/f1/edit?step=1');
  await choose();
  await waitFor(() => expect(screen.getAllByDisplayValue('12-3456789')).toHaveLength(2));
  expect(await saved()).toMatchObject({ clientId: 'c1', importerName: 'Acme Imports, Inc', importerNumber: '12-3456789', consigneeAddress: { address1: '1 Main St', state: 'NV', zip: '89501' } });
  saves.length = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await saved()).toMatchObject({ clientId: null, importerNumber: '12-3456789' });
});

it('on an ISF-5: fills the filer', async () => {
  Object.assign(filing, { filingType: 'ISF-5', isf5Data: { bookingPartyName: 'Booker Co' } });
  open('/shipments/f1/edit?step=1');
  await screen.findByDisplayValue('Booker Co');
  await choose();
  expect(await saved()).toMatchObject({ clientId: 'c1', isf5Data: { ISFFilerName: 'Acme Imports, Inc', ISFFilerNumber: '12-3456789', bookingPartyName: 'Booker Co' } });
});

it('is not offered while amending an ISF CBP holds', async () => {
  Object.assign(filing, { status: 'accepted', cbpState: 'ON_FILE', isfFilerCode: 'S7P', importerNumber: '12-3456789', clientId: 'c1' });
  open('/shipments/f1/edit?amend=1&step=1');
  await screen.findByDisplayValue('12-3456789');
  expect(screen.getByRole('heading', { name: 'Amend ISF' })).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: 'Client' })).toBeNull();
});

it('on an entry: fills importer, bond, payment type and consignee, and saves the client beside the data', async () => {
  open('/abi-documents/e1/edit?step=importer');
  await choose();
  await waitFor(() => expect(screen.getAllByDisplayValue('12-3456789').length).toBeGreaterThan(0));
  const body = await saved();
  expect(body.clientId).toBe('c1');
  expect(body.payload).toEqual({
    ior: { number: '12-3456789', name: 'Acme Imports, Inc' }, bond: { type: '8', taxId: '12-3456789', suretyCode: '036' }, payment: { typeCode: 7 },
    entryConsignee: { name: 'Acme Imports, Inc', taxId: '12-3456789', address: '1 Main St', city: 'Reno', state: 'NV', postalCode: '89501', country: 'US' },
  });
  saves.length = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await saved()).toMatchObject({ clientId: null, payload: {} });
});

it('on an entry: another client without a bond takes the first one\'s off the screen too', async () => {
  open('/abi-documents/e1/edit?step=importer');
  await choose();
  await screen.findByDisplayValue('036');
  fireEvent.click(screen.getByRole('combobox', { name: 'Client' }));
  fireEvent.click(await screen.findByRole('option', { name: /Other/ }));
  await screen.findByDisplayValue('98-7654321');
  expect(screen.queryByDisplayValue('036')).toBeNull();
  expect(screen.queryByDisplayValue('12-3456789')).toBeNull();
  await waitFor(() => expect(saves.at(-1)).toMatchObject({ clientId: 'c2', payload: { bond: {} } }), { timeout: 4000 });
});

it('an entry shows the client it was saved with', async () => {
  entry.clientId = 'c1';
  open('/abi-documents/e1/edit?step=importer');
  expect(await screen.findByText('Acme Imports, Inc.')).toBeTruthy();
});

it('an in-bond keeps the client and takes nothing from its file', async () => {
  open('/inbond/i1/edit');
  await choose();
  expect(await screen.findByRole('button', { name: 'Remove' })).toBeInTheDocument();
  expect(screen.queryByText(/Filled in from/)).toBeNull();
  expect(screen.queryByRole('button', { name: /^use / })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(await saved()).toMatchObject({ clientId: 'c1', payload: { entryType: '61', carrierCode: 'ABCD' } });
  expect(JSON.stringify(saves.at(-1)!.payload)).not.toContain('3456789');
});

it('an in-bond opened again still has its client, and it can be taken off', async () => {
  inbond = { ...inbond, clientId: 'c1' };
  open('/inbond/i1/edit');
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Client' })).toHaveTextContent('Acme Imports, Inc.'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(await saved()).toMatchObject({ clientId: null });
});

it('an in-bond that was sent can still get its client, and shows the way to it', async () => {
  inbond = { ...inbond, status: 'AUTHORIZED', cbpState: 'ON_FILE' };
  open('/inbond/i1');
  await choose();
  expect(await screen.findByRole('link', { name: 'See all filings of this client' })).toHaveAttribute('href', '/clients/c1?view=filings');
  expect(saves).toEqual([expect.objectContaining({ method: 'PUT', clientId: 'c1' })]);
});

it('a client that was not saved on an in-bond is not shown as chosen', async () => {
  inbond = { ...inbond, status: 'AUTHORIZED' };
  open('/inbond/i1');
  fireEvent.click(await screen.findByRole('combobox', { name: 'Client' }));
  fireEvent.click(await screen.findByRole('option', { name: /Other Co/ }));
  await saved();
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Client' })).toHaveTextContent('Choose a client'));
  expect(screen.queryByRole('link', { name: /See all filings/ })).toBeNull();
});

it('a viewer sees whose in-bond it is and cannot change it', async () => {
  auth.role = 'viewer';
  inbond = { ...inbond, clientId: 'c1' };
  open('/inbond/i1');
  expect(await screen.findByRole('link', { name: 'Acme Imports, Inc.' })).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Client' })).toBeNull();
});
