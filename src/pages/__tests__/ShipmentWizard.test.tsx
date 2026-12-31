import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useAuthStore } from '@/hooks/useAuth';
import type { User } from '@/types/auth';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const m = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn(), amend: vi.fn(), create: vi.fn(), toastError: vi.fn(), team: vi.fn(), history: vi.fn() }));
vi.mock('@/api/client', () => ({
  filingsApi: { get: m.get, update: m.update, amend: m.amend, create: m.create },
  approvalsApi: { team: m.team, history: m.history },
  organizationApi: { cbpIdentity: vi.fn().mockResolvedValue({ cbp: { filerCode: null, isfFilerModeDefault: 'SIGMA', sigmaFilerCode: 'S7P', environment: 'CERT' } }) },
  billingApi: { subscription: vi.fn().mockResolvedValue({ noCharge: true }) },
  extractionsApi: {},
}));
vi.mock('@/hooks/useAuth', async (orig) => ({ ...(await orig<object>()), useCurrentUser: () => ({ data: { role: 'operator' } }) }));
vi.mock('@/components/wizard/SameBillNotice', () => ({ SameBillNotice: () => null }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: m.toastError, message: vi.fn() }) }));

import ShipmentWizard from '../ShipmentWizard';

const party = (name: string) => ({ name, address1: '1 Harbor Road', city: 'Ningbo', country: 'CN' });
const stored = (over: Record<string, unknown> = {}) => ({
  id: 'f1', filingType: 'ISF-10', status: 'accepted', cbpState: 'ON_FILE', pendingAction: null, isfFilerCode: 'S7P', cbpTransactionId: 'S7P-00000000001',
  masterBol: 'MAEU1234567', houseBol: 'HLCU7654321', bondType: 'continuous', isfFilerMode: null,
  importerName: 'Acme Imports', importerNumber: '12-3456789', consigneeName: 'Acme Imports', consigneeNumber: '12-3456789',
  consigneeAddress: { name: 'Acme Imports', address1: '5 Main St', city: 'Long Beach', state: 'CA', zip: '90802', country: 'US' },
  buyer: party('Acme Buyer'), seller: party('Old Seller Co'), shipToParty: party('Acme Dock'), manufacturer: [party('Maker Co')],
  consolidator: party('Pack Co'), containerStuffingLocation: party('Stuff Co'),
  scacCode: 'MAEU', vesselName: 'EVER TEST', voyageNumber: '12E', foreignPortOfUnlading: '2709',
  estimatedDeparture: '2026-12-02T00:00:00.000Z', estimatedLading: '2026-12-01T00:00:00.000Z', estimatedArrival: '2026-12-20T00:00:00.000Z',
  commodities: [{ htsCode: '847130', countryOfOrigin: 'CN', description: 'Laptops' }], containers: [{ number: 'MSCU1234567', type: '40' }],
  ...over,
});

function show(filing: Record<string, unknown>, query = '', client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  m.get.mockResolvedValue(filing);
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/shipments/f1/edit${query}`]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/shipments/:id/edit" element={<ShipmentWizard />} />
          <Route path="/shipments/:id" element={<p>Shipment page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
// jsdom has no layout; the select scrolls its options into view.
Element.prototype.scrollIntoView = vi.fn();
const button = (name: string | RegExp) => screen.findByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  m.amend.mockResolvedValue({ transmissionId: 't1' });
  m.update.mockResolvedValue({});
});

describe('required fields', () => {
  it('stops at an empty consignee address and says so beside the button, not over it', async () => {
    show(stored({ status: 'draft', cbpState: 'NOT_ON_FILE', consigneeAddress: null }), '?step=1');
    await screen.findAllByDisplayValue('12-3456789');
    fireEvent.click(await button('Next'));
    expect(await screen.findByText('Street address is required')).toBeInTheDocument();
    expect(screen.getByText('City is required')).toBeInTheDocument();
    expect(screen.getByText('Country is required')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'IOR & consignee' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('3 fields need attention before you continue.');
    expect(m.toastError).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText(/Address Line 1/)).toHaveFocus());
  });

  it('stops at an ISF-5 booking party without a street and city, which CBP needs', async () => {
    show(stored({ filingType: 'ISF-5', status: 'draft', cbpState: 'NOT_ON_FILE', isf5Data: {
      ISFFilerName: 'Carrier Co', ISFFilerNumber: '12-3456789', bookingPartyName: 'Booker Co', bookingPartyCountry: 'NL',
    } }), '?step=1');
    await screen.findByDisplayValue('Booker Co');
    fireEvent.click(await button('Next'));
    expect(await screen.findByText('Booking Party street address is required')).toBeInTheDocument();
    expect(screen.getByText('Booking Party city is required')).toBeInTheDocument();
  });

  it('stops at an empty US port', async () => {
    show(stored({ status: 'draft', cbpState: 'NOT_ON_FILE', foreignPortOfUnlading: null }), '?step=3');
    await screen.findByDisplayValue('EVER TEST');
    fireEvent.click(await button('Next'));
    expect(await screen.findByText('US port of arrival is required')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('1 field needs attention before you continue.');
  });

  it('shows the lading date in the review', async () => {
    show(stored({ status: 'draft', cbpState: 'NOT_ON_FILE' }), '?step=5');
    expect(await screen.findByText('2026-12-01')).toBeInTheDocument();
    expect(screen.getByText('Lading')).toBeInTheDocument();
  });
});

describe('clearing a field on a saved draft', () => {
  const draft = (over: Record<string, unknown> = {}) => stored({ status: 'draft', cbpState: 'NOT_ON_FILE', ...over });
  const saved = async () => {
    await waitFor(() => expect(m.update).toHaveBeenCalled(), { timeout: 3000 });
    return m.update.mock.calls.at(-1)![1];
  };

  it('saves it as cleared, and does not touch what was already empty', async () => {
    show(draft({ voyageNumber: null }), '?step=3');
    fireEvent.change(await screen.findByDisplayValue('EVER TEST'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Est. Lading Date'), { target: { value: '' } });
    const data = await saved();
    expect(data).toMatchObject({ vesselName: null, estimatedLading: null });
    expect(data.voyageNumber).toBeUndefined();
    expect(data.isf5Data).toBeUndefined();
  });

  it('saves a cleared party as cleared', async () => {
    show(draft(), '?step=2');
    fireEvent.change(await screen.findByDisplayValue('Old Seller Co'), { target: { value: '' } });
    expect((await saved()).seller).toBeNull();
  });

  it('clears a value that was typed and saved in the same visit', async () => {
    show(draft({ voyageNumber: null }), '?step=3');
    await screen.findByDisplayValue('EVER TEST');
    fireEvent.change(screen.getByLabelText('Voyage Number'), { target: { value: '9W' } });
    expect((await saved()).voyageNumber).toBe('9W');
    m.update.mockClear();
    fireEvent.change(screen.getByLabelText('Voyage Number'), { target: { value: '' } });
    expect((await saved()).voyageNumber).toBeNull();
  });

  it('keeps the rest of the consignee address when only the street is cleared', async () => {
    show(draft(), '?step=1');
    fireEvent.change(await screen.findByDisplayValue('5 Main St'), { target: { value: '' } });
    const { consigneeAddress } = await saved();
    expect(consigneeAddress).toMatchObject({ city: 'Long Beach' });
    expect(consigneeAddress.address1).toBeUndefined();
  });

  it('drops the house bill and its issuer when the bill becomes a regular one', async () => {
    show(draft({ houseBillScac: 'HLCU' }), '?step=0');
    await screen.findByDisplayValue('HLCU7654321');
    fireEvent.keyDown(screen.getByRole('combobox', { name: /Bill type/ }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: /Regular bill/ }));
    expect(await saved()).toMatchObject({ houseBol: null, houseBillScac: null, masterBol: 'MAEU1234567' });
  });

  it('drops a stored house number that only repeats the master, which the form shows as a regular bill', async () => {
    show(draft({ houseBol: 'MAEU1234567' }), '?step=3');
    fireEvent.change(await screen.findByDisplayValue('EVER TEST'), { target: { value: 'EVER NEW' } });
    expect((await saved()).houseBol).toBeNull();
  });

  it('saves the house bill when a regular bill becomes a house bill', async () => {
    show(draft({ houseBol: null }), '?step=0');
    await screen.findByDisplayValue('MAEU1234567');
    fireEvent.keyDown(screen.getByRole('combobox', { name: /Bill type/ }), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: /House bill/ }));
    fireEvent.change(screen.getByLabelText(/House Bill of Lading/), { target: { value: 'HLCU999' } });
    expect(await saved()).toMatchObject({ houseBol: 'HLCU999', masterBol: 'MAEU1234567' });
  });

  it('saves a house bill typed on an ISF-5 that had none', async () => {
    show(draft({ filingType: 'ISF-5', houseBol: null, isf5Data: { ISFFilerName: 'Carrier Co' } }), '?step=0');
    await screen.findByDisplayValue('MAEU1234567');
    fireEvent.change(screen.getByLabelText(/House Bill of Lading/), { target: { value: 'HLCU999' } });
    expect((await saved()).houseBol).toBe('HLCU999');
  });
});

describe('several manufacturers', () => {
  const LINES = [{ htsCode: '847130', countryOfOrigin: 'CN', description: 'Laptops' }, { htsCode: '610910', countryOfOrigin: 'CN', description: 'Shirts' }];
  const draft = (over: Record<string, unknown>) => stored({ status: 'draft', cbpState: 'NOT_ON_FILE', manufacturer: [party('Maker Co'), party('Second Maker')], commodities: LINES, ...over });

  it('asks who made a line instead of giving it to the first manufacturer', async () => {
    show(draft({}), '?step=4');
    await screen.findByDisplayValue('Laptops');
    fireEvent.click(await button('Next'));
    expect(await screen.findAllByText('Choose which manufacturer made this line')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Cargo' })).toBeInTheDocument();
  });

  it('stops when a manufacturer made nothing', async () => {
    show(draft({ commodities: LINES.map((l) => ({ ...l, manufacturerIndex: 0 })) }), '?step=4');
    await screen.findByDisplayValue('Laptops');
    fireEvent.click(await button('Next'));
    expect(await screen.findByText(/Second Maker has no line/)).toBeInTheDocument();
  });

  it('leaves the lines of a removed manufacturer to be chosen again', async () => {
    show(draft({ manufacturer: ['A', 'B', 'C'].map((n) => party(`Maker ${n}`)), commodities: LINES.map((l, i) => ({ ...l, manufacturerIndex: i })) }), '?step=2');
    await screen.findByDisplayValue('Maker B');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Remove' }))[0]);
    await waitFor(() => expect(m.update).toHaveBeenCalled(), { timeout: 3000 });
    const data = m.update.mock.calls.at(-1)![1];
    expect(data.commodities.map((c: { manufacturerIndex?: number }) => c.manufacturerIndex)).toEqual([0, undefined]);
    expect(data.manufacturer.map((x: { items: unknown[] }) => x.items.length)).toEqual([1, 0]);
  });

  it('saves nothing just because the draft was opened', async () => {
    show(draft({}), '?step=4');
    await screen.findByDisplayValue('Laptops');
    await new Promise((r) => setTimeout(r, 1200));
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe('opening Edit from the shipment page, where the filing is already loaded', () => {
  const openLoaded = (query: string) => {
    const draft = stored({ status: 'draft', cbpState: 'NOT_ON_FILE' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['filing', 'f1'], draft);
    return show(draft, query, client);
  };

  it('does not save an empty form over the draft', async () => {
    const page = openLoaded('?step=3');
    await screen.findByDisplayValue('EVER TEST');
    await new Promise((done) => setTimeout(done, 1200));
    expect(m.update).not.toHaveBeenCalled();
    // Leaving the page sends whatever is still waiting to be saved.
    page.unmount();
    expect(m.update).not.toHaveBeenCalled();
  });

  it('still saves a real change, with the rest of the draft in it', async () => {
    openLoaded('?step=3');
    fireEvent.change(await screen.findByDisplayValue('EVER TEST'), { target: { value: 'EVER NEW' } });
    await waitFor(() => expect(m.update).toHaveBeenCalled(), { timeout: 3000 });
    expect(m.update.mock.calls.at(-1)![1]).toMatchObject({ vesselName: 'EVER NEW', masterBol: 'MAEU1234567', importerName: 'Acme Imports' });
  });
});

describe('amending an ISF CBP accepted', () => {
  it('starts from what CBP holds and saves nothing while typing', async () => {
    show(stored(), '?amend=1&step=2');
    const seller = await screen.findByDisplayValue('Old Seller Co');
    expect(screen.getByRole('heading', { name: 'Amend ISF' })).toBeInTheDocument();
    vi.useFakeTimers();
    fireEvent.change(seller, { target: { value: 'New Seller Co' } });
    vi.advanceTimersByTime(5000);
    vi.useRealTimers();
    expect(m.update).not.toHaveBeenCalled();
  });

  it('sends only the edits, after showing what changes', async () => {
    show(stored(), '?amend=1&step=2');
    fireEvent.change(await screen.findByDisplayValue('Old Seller Co'), { target: { value: 'New Seller Co' } });
    for (let i = 0; i < 3; i++) fireEvent.click(await button('Next'));
    fireEvent.click(await button('Review amendment'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Send this amendment to CBP?' });
    expect(within(dialog).getByText('Old Seller Co, 1 Harbor Road, Ningbo, CN')).toBeInTheDocument();
    expect(within(dialog).getByText('New Seller Co, 1 Harbor Road, Ningbo, CN')).toBeInTheDocument();
    expect(m.amend).not.toHaveBeenCalled();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Send to CBP' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to CBP' }));
    expect(await screen.findByText('Shipment page')).toBeInTheDocument();
    expect(m.amend).toHaveBeenCalledWith('f1', { seller: party('New Seller Co') }, {});
    expect(m.update).not.toHaveBeenCalled();
  });

  it('moves a regular bill stored twice to its new number, and shows that no house bill goes to CBP', async () => {
    show(stored({ masterBol: 'MAEU123456789', houseBol: 'MAEU123456789', houseBillScac: null }), '?amend=1&step=0');
    fireEvent.change(await screen.findByDisplayValue('MAEU123456789'), { target: { value: 'MAEU999999999' } });
    for (let i = 0; i < 5; i++) fireEvent.click(await button('Next'));
    fireEvent.click(await button('Review amendment'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Send this amendment to CBP?' });
    expect(within(dialog).getByText('House bill').parentElement).toHaveTextContent('Was MAEU123456789Now Removed');
    expect(within(dialog).getByText('Master bill').parentElement).toHaveTextContent('Was MAEU123456789Now MAEU999999999');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Send to CBP' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to CBP' }));
    await waitFor(() => expect(m.amend).toHaveBeenCalledWith('f1', { masterBol: 'MAEU999999999', houseBol: '' }, {}));
  });

  it('says so and sends nothing when nothing changed', async () => {
    show(stored(), '?amend=1&step=5');
    await screen.findByText('Old Seller Co');
    fireEvent.click(await button('Review amendment'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing has changed, so there is nothing to send.');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('goes back to the step with a missing field instead of sending', async () => {
    show(stored({ consigneeAddress: null }), '?amend=1&step=5');
    await screen.findByText('Old Seller Co');
    fireEvent.click(await button('Review amendment'));
    expect(await screen.findByRole('heading', { name: 'IOR & consignee' })).toBeInTheDocument();
    expect(screen.getByText('Street address is required')).toBeInTheDocument();
  });

  it('keeps the edits and says why when it could not be sent', async () => {
    m.amend.mockRejectedValue({ body: { code: 'ISF_DATA_INCOMPLETE', error: 'This ISF is missing required information.', issues: [{ field: 'houseBol', message: 'the bill number is too long' }] } });
    show(stored(), '?amend=1&step=2');
    fireEvent.change(await screen.findByDisplayValue('Old Seller Co'), { target: { value: 'New Seller Co' } });
    for (let i = 0; i < 3; i++) fireEvent.click(await button('Next'));
    fireEvent.click(await button('Review amendment'));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Send to CBP' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to CBP' }));
    expect(await screen.findByText(/the bill number is too long/)).toBeInTheDocument();
    expect(screen.getByText('New Seller Co')).toBeInTheDocument();
  });

  describe('with approval before sending', () => {
    const request = (over: object) => ({ id: 'r1', entityType: 'filing', entityId: 'f1', action: 'CORRECT', kind: 'REQUESTED', status: 'REQUESTED', requestedByName: 'Cleo Clerk', warnings: [], problem: null, ...over });
    beforeEach(() => {
      useAuthStore.setState({ user: { id: 'u1', features: { approvals: true } } as unknown as User });
      m.team.mockResolvedValue({ scope: 'ALL', emergencySend: false, approvers: [], me: { mayApprove: false } });
    });
    afterEach(() => { useAuthStore.setState({ user: null }); });
    const review = async () => {
      for (let i = 0; i < 3; i++) fireEvent.click(await button('Next'));
      fireEvent.click(await button('Review amendment'));
      return screen.findByRole('alertdialog');
    };

    it('puts the changes sent back on the form, and asks again', async () => {
      m.amend.mockRejectedValue(Object.assign(new Error('x'), { body: { code: 'APPROVAL_REQUESTED' } }));
      m.history.mockResolvedValue({ data: [request({ status: 'RETURNED', decidedByName: 'Lee Holder', note: 'Check the city.', proposed: { edits: { seller: party('Asked Seller Co') } } })] });
      show(stored(), '?amend=1&step=2');
      expect(await screen.findByText(/Lee Holder sent the last changes back: Check the city\./)).toBeInTheDocument();
      fireEvent.click(await button('Use those changes'));
      await screen.findByDisplayValue('Asked Seller Co');
      const dialog = await review();
      const ask = await within(dialog).findByRole('button', { name: 'Ask for approval' });
      await waitFor(() => expect(ask).toBeEnabled());
      fireEvent.click(ask);
      expect(await screen.findByText('Shipment page')).toBeInTheDocument();
      expect(m.amend).toHaveBeenCalledWith('f1', { seller: party('Asked Seller Co') }, { askApproval: true });
    });

    it.each([['the same changes are approved', 'New Seller Co', 'Send to CBP'], ['other changes are approved', 'Other Seller Co', 'Ask for approval']])('when %s, the button follows', async (_why, approved, label) => {
      // Stored copies have their keys in another order.
      const { name, ...rest } = party(approved);
      m.history.mockResolvedValue({ data: [request({ status: 'APPROVED', proposed: { edits: { seller: { ...rest, name } } } })] });
      show(stored(), '?amend=1&step=2');
      fireEvent.change(await screen.findByDisplayValue('Old Seller Co'), { target: { value: 'New Seller Co' } });
      expect(await within(await review()).findByRole('button', { name: label })).toBeInTheDocument();
    });
  });

  it('can put the changes CBP rejected back on the form', async () => {
    show(stored({ rejectedChanges: { seller: party('Rejected Seller Co') } }), '?amend=1&step=2');
    await screen.findByDisplayValue('Old Seller Co');
    fireEvent.click(await button('Use the rejected changes'));
    expect(await screen.findByDisplayValue('Rejected Seller Co')).toBeInTheDocument();
  });

  it.each([
    ['CBP has not answered the last amendment', { status: 'amended', pendingAction: 'REPLACE' }, '?amend=1', /waiting for CBP's answer/],
    ['the ISF was never accepted', { status: 'submitted', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD' }, '?amend=1', /waiting for CBP's answer/],
    ['an accepted ISF is opened for a plain edit', {}, '', /CBP has accepted this ISF/],
  ])('offers no form when %s', async (_why, over, query, message) => {
    show(stored(over), query);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    expect(m.update).not.toHaveBeenCalled();
  });
});
