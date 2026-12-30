/** The entry page: what a filer reads after CBP answers, and where the fix buttons lead. */
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/hooks/useAuth';
import type { User } from '@/types/auth';
import ABIDocumentDetailPage from '../ABIDocumentDetailPage';

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), estimateDuty: vi.fn(), cbpActivity: vi.fn(), reopenRejected: vi.fn(), send: vi.fn(), sendRelease: vi.fn(), giveUpRelease: vi.fn() } }));
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), abiDocumentsApi: api, organizationApi: { cbpIdentity: async () => ({ cbp: { environment: 'CERT' } }) } }));
vi.mock('@/components/shipment-detail/usePortName', () => ({ usePortName: () => null }));

const lastError = JSON.stringify({ summary: 'TRANSACTION DATA REJECTED', errors: [{
  source: 'entry-summary', code: '433', severity: 'F', narrative: 'HTS Nbr Unknown', blocking: true, audience: 'filer',
  pointers: [{ type: 'LINITM', text: '001' }, { type: 'TARIFF', text: '8507600020' }],
}] });
const doc = (over: object = {}) => ({
  id: 'e1', status: 'REJECTED', cbpState: 'NOT_ON_FILE', lastTransmissionId: 't1', pendingAction: null, entryNumber: 'QA190000703',
  entryType: '01', createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-10T15:00:00.010Z', respondedAt: '2026-11-10T15:00:00.000Z',
  payload: {}, lastError, ...over,
});
const Where = () => { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; };
let goTo: (path: string) => void;
const Nav = () => { goTo = useNavigate(); return null; };
let client: QueryClient;
const show = (over: object = {}) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.get.mockResolvedValue({ data: doc(over) });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/abi-documents/e1']}>
        <Nav />
        <Routes>
          <Route path="/abi-documents/:id" element={<ABIDocumentDetailPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  api.estimateDuty.mockResolvedValue({ data: { estimable: false, issues: [] } });
  api.cbpActivity.mockResolvedValue({ entry: { id: 'e1', status: 'REJECTED', pendingAction: null }, transmissions: [] });
  api.reopenRejected.mockReset().mockResolvedValue({});
});

describe('ABIDocumentDetailPage', () => {
  it('shows the entry number as XXX-NNNNNNN-N, never the bare digits', async () => {
    const { container } = show();
    expect(await screen.findByRole('heading', { level: 1, name: 'QA1-9000070-3' })).toBeInTheDocument();
    expect(container.textContent).not.toContain('QA190000703');
  });

  it('sends the filer to the step that fixes the error, and prints no JSON', async () => {
    const { container } = show();
    const fix = await screen.findByRole('button', { name: /in the Invoices step/ });
    expect(container.textContent).not.toMatch(/"code"|"errors"/);
    fireEvent.click(fix);
    expect(screen.getByTestId('where')).toHaveTextContent('/abi-documents/e1/edit?step=invoices');
  });

  it('puts a rejected replacement back before opening the step', async () => {
    show({ status: 'ACCEPTED', cbpState: 'ON_FILE', rejectedPayload: {} });
    fireEvent.click(await screen.findByRole('button', { name: /in the Invoices step/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('?step=invoices'));
    expect(api.reopenRejected).toHaveBeenCalledWith('e1');
  });

  it('offers no changes on an entry CBP cancelled', async () => {
    show({ status: 'CANCELLED', cbpState: 'ON_FILE', cargoReleaseStatus: 'CANCELLED', lastError: 'Cancelled by CBP: ENTRY CANCELLED (no bill match after 30 days)' });
    expect(await screen.findByText('CBP cancelled this entry.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit and replace|Delete at CBP/ })).not.toBeInTheDocument();
  });

  it('does not say sending to CBP cannot be undone: an entry can be replaced or deleted', async () => {
    show({ status: 'DRAFT', lastTransmissionId: null, lastError: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit to CBP' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).queryByText(/cannot be undone/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/send a replacement/)).toBeInTheDocument();
    expect(await within(dialog).findByText('CBP certification (test)')).toBeInTheDocument();
  });

  it('sends the version the warnings were about, not one a colleague saved meanwhile', async () => {
    const warnings = [{ code: 'POWER_EXPIRED', message: 'The power of attorney from Acme expired.' }];
    api.send.mockReset().mockRejectedValueOnce({ status: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings } }).mockResolvedValue({});
    show({ status: 'DRAFT', lastTransmissionId: null, lastError: null, version: 3 });
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit to CBP' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Transmit/ }));
    await screen.findByText(warnings[0].message);
    api.get.mockResolvedValue({ data: doc({ status: 'DRAFT', lastTransmissionId: null, lastError: null, version: 4, entryNumber: 'QA190000711' }) });
    await client.invalidateQueries();
    await screen.findAllByText('QA1-9000071-1');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls[1]).toMatchObject(['e1', ['POWER_EXPIRED'], { version: 3 }, {}]);
  });

  it('drops the question when another entry is opened', async () => {
    api.send.mockReset().mockRejectedValueOnce({ status: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings: [{ code: 'POWER_EXPIRED', message: 'Expired.' }] } });
    show({ status: 'DRAFT', lastTransmissionId: null, lastError: null, version: 3 });
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit to CBP' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Transmit/ }));
    await screen.findByText('Expired.');
    act(() => goTo('/abi-documents/e2'));
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith('e2'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });
});

describe('release first, summary later', () => {
  const draft = { status: 'DRAFT', lastTransmissionId: null, lastError: null, respondedAt: null, version: 3, modeOfTransport: '11' };
  const release = (over: object) => ({ ...draft, cargoRelease: {
    id: 'r1', status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', entryNumber: 'QA190000703', lastError: null, acceptedAt: null, givenUpAt: null,
    releaseDate: null, summaryDue: null, summaryDaysLeft: null, live: true, locksEntry: true, canGiveUp: false, entryType: null, portOfEntry: null, ...over,
  } });
  const accepted = { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, acceptedAt: '2026-12-01T10:00:00Z' };
  const staff = (on: boolean) => useAuthStore.setState({ user: { features: { releaseFirst: on } } as unknown as User });
  const panel = () => screen.findByRole('region', { name: 'Release and summary' });
  beforeEach(() => { staff(true); api.sendRelease.mockReset().mockResolvedValue({ outcome: 'SENT' }); api.giveUpRelease.mockReset().mockResolvedValue({}); });
  afterEach(() => staff(false));

  it('is a choice when sending, and only with the feature on', async () => {
    staff(false);
    const { unmount } = show(draft);
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit to CBP' }));
    expect(within(await screen.findByRole('alertdialog')).queryByRole('radio')).toBeNull();
    unmount();
    staff(true);
    show(draft);
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit to CBP' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('radio', { name: 'Release and summary together' })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Release first, summary later' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send release' }));
    await waitFor(() => expect(api.sendRelease).toHaveBeenCalledWith('e1', undefined, expect.objectContaining({ version: 3 }), {}));
  });

  it('asks about warnings and then sends the release, not the entry', async () => {
    const warnings = [{ code: 'RELEASE_AGENCY_DATA_MAYBE', message: 'Another agency may need data.' }];
    api.send.mockReset();
    api.sendRelease.mockReset().mockRejectedValueOnce({ status: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings } }).mockResolvedValue({ outcome: 'SENT' });
    show(draft);
    fireEvent.click(await screen.findByRole('button', { name: 'Transmit to CBP' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Release first, summary later' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send release' }));
    await screen.findByText(warnings[0].message);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    await waitFor(() => expect(api.sendRelease).toHaveBeenLastCalledWith('e1', ['RELEASE_AGENCY_DATA_MAYBE'], expect.objectContaining({ version: 3 }), {}));
    expect(api.send).not.toHaveBeenCalled();
  });

  it('while the release waits, nothing can be sent or deleted', async () => {
    show(release({}));
    const p = within(await panel());
    expect(p.getByText('Sent')).toBeInTheDocument();
    expect(p.getByText('Not sent')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Transmit|Send|Delete/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('never says released for an accepted release, and says why there is no due date', async () => {
    const { container } = show(release(accepted));
    const p = within(await panel());
    expect(p.getByText(/has not released the goods yet/)).toBeInTheDocument();
    expect(p.getByText(/due date shows here once CBP releases the goods/)).toBeInTheDocument();
    expect(p.getByText(/use CBP's ACE Portal/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/CBP released|Summary due by/);
    expect(screen.getByRole('button', { name: 'Send summary' })).toBeInTheDocument();
  });

  it('shows the due date once CBP released the goods', async () => {
    show(release({ ...accepted, status: 'RELEASED', releaseDate: '20270315', summaryDue: '20270329', summaryDaysLeft: 4 }));
    expect(within(await panel()).getByText('Summary due by Mar 29, 2027, 4 working days left')).toBeInTheDocument();
    expect(screen.getAllByText('CBP released the goods on Mar 15, 2027.')[0]).toBeInTheDocument();
  });

  it('a rejected release can be corrected, sent again, or filed together', async () => {
    const error = JSON.stringify({ summary: 'REJECTED', errors: [{ source: 'cargo-release', code: '214', narrative: 'LINE SUBJ TO QUOTA', blocking: true, audience: 'filer', pointers: [] }] });
    show(release({ status: 'REJECTED', pendingAction: null, locksEntry: false, canGiveUp: true, lastError: error }));
    expect(await screen.findByText('These goods are under quota. File the release and summary together.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Correct' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send release again' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'File together instead' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'File together' }));
    await waitFor(() => expect(api.giveUpRelease).toHaveBeenCalledWith('e1'));
  });

  it('keeps an accepted summary from being deleted, but not from being replaced', async () => {
    show({ ...release(accepted), status: 'ACCEPTED', cbpState: 'ON_FILE', lastTransmissionId: 't2', respondedAt: '2026-12-05T10:00:00Z' });
    expect(await screen.findByText('CBP accepted the entry summary.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit and replace' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete at CBP|Send/ })).toBeNull();
  });

  it('does not show why the two together were rejected once the release went on its own', async () => {
    const old = { status: 'REJECTED', lastTransmissionId: 't1', lastError, respondedAt: '2026-11-10T15:00:00.000Z' };
    show({ ...release({ ...accepted }), ...old });
    await panel();
    expect(screen.queryByText(/HTS Nbr Unknown|tariff number/i)).toBeNull();
    cleanup();
    show({ ...release({ ...accepted }), ...old, respondedAt: '2026-12-05T10:00:00Z' });
    expect(await screen.findByRole('button', { name: /in the Invoices step/ })).toBeInTheDocument();
  });
});
