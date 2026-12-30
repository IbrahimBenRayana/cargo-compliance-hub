/** Moving around the entry wizard: ?step= links, jumping between steps, and what Review says. */
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { abiDocumentsApi, type AbiDocument } from '@/api/client';
import { useAuthStore } from '@/hooks/useAuth';
import type { User } from '@/types/auth';
import ABIDocumentWizard from '../ABIDocumentWizard';

const flush = vi.hoisted(() => vi.fn(async () => undefined));
const create = vi.hoisted(() => vi.fn());
const sendRelease = vi.hoisted(() => vi.fn(async () => ({ outcome: 'SENT' })));
const doc = {
  id: 'e1', status: 'DRAFT', updatedAt: '2026-12-01T10:00:00.000Z',
  payload: {
    entryType: '01', modeOfTransport: '11', bond: { type: '8' }, payment: { typeCode: 1 }, location: { portOfEntry: '2704' },
    manifest: [{ ports: { portOfUnlading: '2709' } }],
  },
} as unknown as AbiDocument;

const COMPLETE = {
  entryType: '01', modeOfTransport: '11', entryNumber: 'ZZZ-1234567-8', firms: 'Z123',
  dates: { entryDate: '20261201', importDate: '20261201', arrivalDate: '20261201' },
  location: { portOfEntry: '2704', destinationStateUS: 'CA' },
  ior: { number: '12-3456789', name: 'Example Imports', usImporterOfRecord: true, usIorAttested: true },
  bond: { type: '8', taxId: '12-3456789', suretyCode: '001' }, payment: { typeCode: 1 },
  entryConsignee: { name: 'Example Imports', taxId: '12-3456789', address: '1 Main St', city: 'Los Angeles', state: 'CA', postalCode: '90001', country: 'US' },
  manifest: [{
    bill: { type: 'M', mBOL: 'ABCD12345678', hBOL: 'ABCD12345678', groupBOL: 'N' }, carrier: { code: 'ABCD', vesselName: 'EXAMPLE STAR' },
    ports: { portOfUnlading: '2704', portOfLading: '57035', foreignPortOfLading: '57035' }, quantity: '10', quantityUOM: 'CT',
    invoices: [{
      purchaseOrder: 'PO1', invoiceNumber: 'INV1', exportDate: '20261101', relatedParties: 'N', countryOfExport: 'CN', currency: 'USD', exchangeRate: 1,
      items: [{
        sku: 'A', htsNumber: '8507600030', description: 'Batteries', origin: { country: 'CN' }, values: { currency: 'USD', exchangeRate: 1, totalValueOfGoods: 100 },
        quantity1: '5', weight: { gross: '10', uom: 'K' }, parties: [{ type: 'manufacturer', name: 'Example Works', address: '1 Factory Rd', city: 'Leeds', country: 'GB' }, { type: 'seller', name: 'Example Trading', address: '2 Trade St', city: 'Leeds', country: 'GB' }],
      }],
    }],
  }],
};

vi.mock('@/hooks/useAbiDocument', () => ({
  useAbiDocument: (id?: string) => ({ data: id ? { data: doc } : undefined, isLoading: false, isError: false }),
  useAbiDocumentAutosave: () => ({ save: vi.fn(), flush, isSaving: false, error: null }),
  useCreateAbiDocument: () => ({ mutateAsync: create }),
  useSendAbiDocument: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSendRelease: () => ({ mutateAsync: sendRelease, isPending: false }),
  useDutyEstimate: () => ({ data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useHtsUnits: () => ({}),
}));
vi.mock('@/components/abi-wizard/CbpPreflightCard', () => ({ CbpPreflightCard: () => null }));

const open = (path: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/abi-documents/new" element={<ABIDocumentWizard />} />
        <Route path="/abi-documents/:id/edit" element={<ABIDocumentWizard />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const title = () => document.getElementById('step-title')?.textContent;
const stepButton = (name: string) => screen.getByRole('button', { name: new RegExp(`^Step \\d: ${name}`) });

beforeEach(() => { flush.mockClear(); create.mockReset().mockResolvedValue({ data: doc }); });

describe('?step=', () => {
  it.each([
    ['entry', 'Entry'], ['importer', 'Importer'], ['consignee', 'Consignee'], ['manifest', 'Manifest'],
    ['invoices', 'Invoices'], ['review', 'Review'], ['nonsense', 'Entry'], ['', 'Entry'],
  ])('"%s" opens %s', (step, expected) => {
    open(`/abi-documents/e1/edit?step=${step}`);
    expect(title()).toBe(expected);
  });
});

describe('starting from an ISF or a manifest', () => {
  it.each([['fromShipment', 'filingId'], ['fromManifest', 'manifestQueryId']])('?%s copies it as the page opens, once', async (param, key) => {
    open(`/abi-documents/new?${param}=x1`);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith({ payload: { entryType: '01' }, [key]: 'x1' });
    await waitFor(() => expect(stepButton('Invoices')).toBeEnabled()); // the saved draft
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a blank new entry makes no draft until something is typed', () => {
    open('/abi-documents/new');
    expect(create).not.toHaveBeenCalled();
  });
});

it('does not pull the filer back when the draft arrives after they left', async () => {
  let arrive = (_: unknown) => {};
  create.mockReset().mockReturnValue(new Promise((r) => { arrive = r; }));
  let go = (_: string) => {};
  let at = '';
  const Probe = () => { go = useNavigate(); at = useLocation().pathname; return null; };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/abi-documents/new?fromShipment=f1']}>
        <Probe />
        <Routes><Route path="/abi-documents/new" element={<ABIDocumentWizard />} /><Route path="*" element={null} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(create).toHaveBeenCalled());
  act(() => go('/shipments'));
  await act(async () => { arrive({ data: doc }); await new Promise((r) => setTimeout(r, 20)); });
  expect(at).toBe('/shipments');
});

describe('jumping between steps', () => {
  it('goes anywhere on an existing entry, saving before Review', async () => {
    open('/abi-documents/e1/edit');
    fireEvent.click(stepButton('Invoices'));
    await waitFor(() => expect(title()).toBe('Invoices'));
    expect(flush).not.toHaveBeenCalled();
    fireEvent.click(stepButton('Review'));
    await waitFor(() => expect(title()).toBe('Review'));
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('does not call a skipped, incomplete step done', () => {
    open('/abi-documents/e1/edit?step=review');
    expect(stepButton('Consignee').getAttribute('aria-label')).toBe('Step 3: Consignee');
  });

  it('a new entry still goes step by step', () => {
    open('/abi-documents/new?step=invoices');
    expect(title()).toBe('Entry');
    expect(stepButton('Invoices')).toBeDisabled();
  });
});

describe('Review', () => {
  it('names codes the way CBP does', () => {
    open('/abi-documents/e1/edit?step=review');
    for (const text of ['01 Consumption, free and dutiable', '11 Vessel, containerized', '8 Continuous', '1 Individual payment']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText(/^2704 Los Angeles/)).toBeInTheDocument();
    expect(screen.getByText(/^2709 Long Beach/)).toBeInTheDocument();
  });

  it('asks for the seller, as the Invoices step does', () => {
    const partial = doc.payload;
    const noSeller = structuredClone(COMPLETE);
    noSeller.manifest[0].invoices[0].items[0].parties.pop();
    doc.payload = noSeller as unknown as typeof doc.payload;
    try {
      open('/abi-documents/e1/edit?step=review');
      expect(screen.queryByText('Every field is filled in')).toBeNull();
      expect(screen.getByText(/Seller with its name/)).toBeInTheDocument();
    } finally { doc.payload = partial; }
  });

  it('says an accepted entry can be replaced or deleted, before sending and in the confirmation', () => {
    const partial = doc.payload;
    doc.payload = COMPLETE as unknown as typeof doc.payload;
    try {
      open('/abi-documents/e1/edit?step=review');
      const told = /After CBP accepts it, you can still replace or delete it at CBP while CBP allows it/;
      expect(screen.getByText('10 CT Carton')).toBeInTheDocument();
      expect(screen.getByText('Every field is filled in').parentElement?.textContent).toMatch(told);
      fireEvent.click(screen.getByRole('button', { name: 'Transmit to CBP' }));
      expect(screen.getByRole('alertdialog').textContent).toMatch(told);
    } finally {
      doc.payload = partial;
    }
  });

  it('shows the related-party answer for each invoice, or that there is none', () => {
    const partial = doc.payload;
    const [first] = COMPLETE.manifest[0].invoices;
    doc.payload = { ...COMPLETE, manifest: [{ ...COMPLETE.manifest[0], invoices: [first, { ...first, invoiceNumber: 'INV2', relatedParties: undefined }] }] } as unknown as typeof doc.payload;
    try {
      open('/abi-documents/e1/edit?step=review');
      expect(screen.getByRole('row', { name: /INV1.*No/ })).toBeInTheDocument();
      expect(screen.getByRole('row', { name: /INV2.*Not answered/ })).toBeInTheDocument();
    } finally {
      doc.payload = partial;
    }
  });
});

it('sending a replacement refreshes the entry, so its page looks for the new answer', async () => {
  const before = { ...doc };
  Object.assign(doc, { status: 'ACCEPTED', cbpState: 'ON_FILE', lastTransmissionId: 't1', pendingAction: null, payload: COMPLETE });
  const send = vi.spyOn(abiDocumentsApi, 'cbpAction').mockResolvedValue({} as never);
  const refresh = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
  try {
    open('/abi-documents/e1/edit?step=review');
    fireEvent.click(screen.getByRole('button', { name: 'Send replacement to CBP' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit now' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('e1', 'REPLACE', undefined, expect.anything(), {}));
    await waitFor(() => expect(refresh).toHaveBeenCalledWith({ queryKey: ['abi-documents'] }));
  } finally {
    for (const k of Object.keys(doc)) delete (doc as unknown as Record<string, unknown>)[k];
    Object.assign(doc, before); send.mockRestore(); refresh.mockRestore();
  }
});

describe('release first, summary later', () => {
  const before = { ...doc };
  /** Everything a release needs, and nothing that only the summary does. */
  const forRelease = structuredClone(COMPLETE) as Record<string, any>;
  delete forRelease.dates; delete forRelease.payment; delete forRelease.firms;
  delete forRelease.manifest[0].ports;
  delete forRelease.manifest[0].invoices[0].invoiceNumber;
  const live = { live: true, locksEntry: true, canGiveUp: false, status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', entryNumber: 'ZZZ12345678', entryType: null, portOfEntry: null, releaseDate: null, summaryDue: null, summaryDaysLeft: null };
  const staff = (on: boolean) => useAuthStore.setState({ user: { features: { releaseFirst: on } } as unknown as User });
  beforeEach(() => { sendRelease.mockClear(); staff(true); Object.assign(doc, { payload: forRelease }); });
  afterEach(() => {
    staff(false);
    for (const k of Object.keys(doc)) delete (doc as unknown as Record<string, unknown>)[k];
    Object.assign(doc, before);
  });

  it('is not offered while the feature is off, also not by its address', () => {
    staff(false);
    open('/abi-documents/e1/edit?step=review&filing=release');
    expect(screen.queryByText('How do you want to file?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Transmit to CBP' })).toBeDisabled();
  });

  it('sends the release although the summary is not complete, and says what is left for it', async () => {
    open('/abi-documents/e1/edit?step=review');
    expect(screen.getByRole('button', { name: 'Transmit to CBP' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Release first, summary later' }));
    const later = screen.getByText(/For the summary later:/).parentElement?.textContent;
    expect(later).toContain('Entry Date');
    expect(later).not.toContain('Entry Number');
    fireEvent.click(screen.getByRole('button', { name: 'Send release to CBP' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('Only the cargo release goes.');
    fireEvent.click(screen.getByRole('button', { name: 'Transmit now' }));
    await waitFor(() => expect(sendRelease).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1' })));
  });

  it('counts a step as done when only summary data is missing', () => {
    open('/abi-documents/e1/edit?step=review&filing=release');
    expect(stepButton('Entry').getAttribute('aria-label')).toBe('Step 1: Entry, done');
    expect(stepButton('Invoices').getAttribute('aria-label')).toBe('Step 5: Invoices, done');
  });

  it('is not offered for a type or transport that cannot go first', () => {
    Object.assign(doc, { payload: { ...forRelease, modeOfTransport: '50' } });
    open('/abi-documents/e1/edit?step=review');
    expect(screen.queryByText('How do you want to file?')).toBeNull();
  });

  it('cannot send the summary while the release waits, and locks what CBP knows the release by', () => {
    Object.assign(doc, { entryNumber: 'ZZZ12345678', entryType: '01', portOfEntry: '2704', payload: COMPLETE, cargoRelease: live });
    open('/abi-documents/e1/edit?step=review');
    expect(screen.getByText('You can send the summary once CBP accepts the release.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /to CBP$/ })).toBeNull();
    fireEvent.click(stepButton('Entry'));
    expect(screen.getByRole('textbox', { name: /Entry Number/ })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: /Port of Entry/ })).toBeDisabled();
  });

  it('lets a type that was changed go back to the one CBP accepted', () => {
    Object.assign(doc, { entryNumber: 'ZZZ12345678', entryType: '03', portOfEntry: '2704', payload: COMPLETE, cargoRelease: { ...live, status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, entryType: '01', portOfEntry: '2704' } });
    open('/abi-documents/e1/edit');
    expect(screen.getByRole('combobox', { name: /Entry Type/ })).toBeEnabled();
  });

  it('sends the summary once CBP has the release', () => {
    Object.assign(doc, { payload: COMPLETE, cargoRelease: { ...live, status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null } });
    open('/abi-documents/e1/edit?step=review');
    expect(screen.queryByText('How do you want to file?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send summary to CBP' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Send summary to CBP' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('CBP already has the release of this entry.');
    expect(document.body.textContent).not.toMatch(/or delete it/);
  });

  it('keeps only the number when CBP may have a send that counts as not received', () => {
    Object.assign(doc, { payload: COMPLETE, cargoRelease: { ...live, status: 'NOT_SENT', pendingAction: null, live: false, locksEntry: false, numberLocked: true } });
    open('/abi-documents/e1/edit?step=entry');
    expect(screen.getByLabelText(/Entry Number/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Assign next number' })).toBeDisabled();
    expect(screen.queryByText(/entry type and port of entry cannot change/)).toBeNull();
  });
});
