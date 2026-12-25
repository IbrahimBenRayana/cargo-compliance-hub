/** The entry page: what a filer reads after CBP answers, and where the fix buttons lead. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ABIDocumentDetailPage from '../ABIDocumentDetailPage';

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), estimateDuty: vi.fn(), cbpActivity: vi.fn(), reopenRejected: vi.fn() } }));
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
const show = (over: object = {}) => {
  api.get.mockResolvedValue({ data: doc(over) });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/abi-documents/e1']}>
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
});
