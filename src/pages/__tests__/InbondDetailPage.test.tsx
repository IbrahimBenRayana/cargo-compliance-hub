/**
 * In-bond detail page: CBP actions per status behind the nativeEnabled
 * rollout switch (docs/specs/native-inbond.md, UI). With the switch off the
 * page must look as it did before native sending existed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { InbondDetailResponse, InbondEvent, InbondFiling } from '@/api/client';
import InbondDetailPage from '../InbondDetailPage';
import { parseInbondRejection } from '@/components/inbond/InbondCbpMessages';
import { inbondSendErrorMessage } from '@/components/inbond/inbondSendErrors';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

const { downloadPdf, saveFile } = vi.hoisted(() => ({ downloadPdf: vi.fn(), saveFile: vi.fn() }));
vi.mock('@/api/client', async (real) => ({ ...(await real<object>()), inbondApi: { downloadPdf } }));
vi.mock('@/lib/saveFile', () => ({ saveFile }));

let detail: InbondDetailResponse;
const transmit = vi.fn();
const cancel = vi.fn();
const reopen = vi.fn();
const transmitEvent = vi.fn();

const mutation = (fn: ReturnType<typeof vi.fn>) => ({
  mutateAsync: fn,
  mutate: fn,
  isPending: false,
  variables: undefined,
});

// This broker keeps no client files; choosing a client is in chosenClient.test.tsx.
vi.mock('@/components/inbond/InbondClient', () => ({ InbondClient: () => null }));
// Has its own tests.
vi.mock('@/components/documents/FilingDocuments', () => ({ FilingDocuments: () => null }));
vi.mock('@/hooks/useInbond', () => ({
  useInbondFiling: () => ({ data: detail, isLoading: false, isError: false, error: null }),
  useBuildInbond: () => mutation(vi.fn()),
  useDeleteInbond: () => mutation(vi.fn()),
  useRecordInbondEvent: () => mutation(vi.fn()),
  useTransmitInbond: () => mutation(transmit),
  useCancelInbondAtCbp: () => mutation(cancel),
  useReopenInbond: () => mutation(reopen),
  useTransmitInbondEvent: () => mutation(transmitEvent),
}));

const NOW = '2026-12-01T10:00:00.000Z';

function makeFiling(over: Partial<InbondFiling> = {}): InbondFiling {
  return {
    id: 'f1',
    orgId: 'o1',
    createdById: 'u1',
    status: 'DRAFT',
    entryType: '61',
    inbondNumber: '123456785',
    carrierCode: 'ABCD',
    portOfDestination: '2704',
    primaryBill: null,
    payload: { bills: [] },
    wireText: null,
    createdAt: NOW,
    updatedAt: NOW,
    events: [],
    cbpState: 'NOT_ON_FILE',
    pendingAction: null,
    filerCode: null,
    rejectionReason: null,
    history: [],
    ...over,
  };
}

function makeEvent(over: Partial<InbondEvent> = {}): InbondEvent {
  return {
    id: 'e1',
    filingId: 'f1',
    action: '1',
    payload: { port: '2704', firmsCode: 'E123' },
    wireText: null,
    status: 'RECORDED',
    occurredAt: NOW,
    createdAt: NOW,
    rejectionReason: null,
    respondedAt: null,
    ...over,
  };
}

function renderPage(filing: InbondFiling, nativeEnabled: boolean, deadline: InbondDetailResponse['deadline'] = null) {
  detail = { filing, nativeEnabled, deadline };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider>
      <MemoryRouter initialEntries={['/inbond/f1']}>
        <Routes>
          <Route path="/inbond/:id" element={<InbondDetailPage />} />
        </Routes>
      </MemoryRouter>
    </TooltipProvider></QueryClientProvider>,
  );
}

const btn = (name: RegExp) => screen.queryByRole('button', { name });

const REJECTION = JSON.stringify({
  summary: 'CBP rejected the in-bond.',
  errors: [
    { code: 'W12', narrative: 'VALUE MISSING', explanation: 'Value is advisory.', blocking: false },
    { code: 'B07', narrative: 'BONDED CARRIER NOT ON FILE', explanation: 'The bonded carrier ID is unknown to CBP.', blocking: true },
  ],
});

describe('InbondDetailPage with native sending on', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows Send to CBP on READY and sends', async () => {
    transmit.mockResolvedValue({ transmissionId: 't1', outcome: 'SENT', filerCode: 'S7P', status: 'TRANSMITTED', pendingAction: 'ADD' });
    renderPage(makeFiling({ status: 'READY' }), true);
    const send = btn(/send to cbp/i);
    expect(send).toBeInTheDocument();
    expect(btn(/cancel at cbp/i)).toBeNull();
    expect(btn(/reopen/i)).toBeNull();
    fireEvent.click(send!);
    await waitFor(() => expect(transmit).toHaveBeenCalledWith({ id: 'f1', sendAs: {} }));
    expect(toastMock.success).toHaveBeenCalled();
  });

  it('shows Cancel at CBP on AUTHORIZED behind a confirm that explains there is no amend', async () => {
    cancel.mockResolvedValue({ transmissionId: 't2', outcome: 'SENT', filerCode: 'S7P', status: 'AUTHORIZED', pendingAction: 'DELETE' });
    renderPage(makeFiling({ status: 'AUTHORIZED', cbpState: 'ON_FILE' }), true);
    expect(btn(/^send to cbp$/i)).toBeNull();
    fireEvent.click(btn(/cancel at cbp/i)!);
    expect(await screen.findByText(/CBP has no amend for in-bonds/)).toBeInTheDocument();
    expect(cancel).not.toHaveBeenCalled();
    const confirm = screen.getAllByRole('button', { name: /cancel at cbp/i }).at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() => expect(cancel).toHaveBeenCalledWith({ id: 'f1', sendAs: {} }));
  });

  it('shows Reopen on CANCELLED', async () => {
    reopen.mockResolvedValue({ filing: makeFiling() });
    renderPage(makeFiling({ status: 'CANCELLED', cbpState: 'DELETED' }), true);
    fireEvent.click(btn(/reopen/i)!);
    await waitFor(() => expect(reopen).toHaveBeenCalledWith('f1'));
    expect(btn(/send to cbp/i)).toBeNull();
    expect(btn(/cancel at cbp/i)).toBeNull();
  });

  it("renders CBP's messages on REJECTED, blocking first, with Reopen", () => {
    renderPage(makeFiling({ status: 'REJECTED', rejectionReason: REJECTION }), true);
    expect(screen.getByText(/CBP rejected this in-bond/)).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'CBP messages' });
    const items = list.querySelectorAll('li');
    expect(items[0].textContent).toContain('B07');
    expect(items[0].textContent).toContain('BONDED CARRIER NOT ON FILE');
    expect(items[1].textContent).toContain('W12');
    expect(btn(/reopen/i)).toBeInTheDocument();
  });

  it('shows the 422 field issues when CBP data is incomplete', async () => {
    transmit.mockRejectedValue(Object.assign(new Error('Fix the fields'), {
      status: 422,
      body: { error: 'Fix the fields', code: 'INBOND_DATA_INCOMPLETE', issues: [{ field: 'bondedCarrierId', message: 'Bonded carrier ID is required' }] },
    }));
    renderPage(makeFiling({ status: 'READY' }), true);
    fireEvent.click(btn(/send to cbp/i)!);
    expect(await screen.findByText('Bonded carrier ID is required')).toBeInTheDocument();
    expect(toastMock.error).toHaveBeenCalledWith('Fix the fields');
  });

  it('waits quietly while CBP is answering and disables actions', () => {
    renderPage(makeFiling({ status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: 'DELETE' }), true);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for CBP');
    expect(btn(/cancel at cbp/i)).toBeDisabled();
    expect(btn(/record event/i)).toBeDisabled();
  });

  it('offers a send button on recorded and rejected events, with the rejection in CBP words', () => {
    renderPage(
      makeFiling({
        status: 'AUTHORIZED',
        cbpState: 'ON_FILE',
        events: [
          makeEvent({ id: 'e1', status: 'RECORDED' }),
          makeEvent({ id: 'e2', status: 'REJECTED', rejectionReason: REJECTION }),
          makeEvent({ id: 'e3', status: 'ACCEPTED' }),
        ],
      }),
      true,
    );
    expect(btn(/^send to cbp$/i)).toBeEnabled();
    expect(btn(/send again/i)).toBeEnabled();
    expect(screen.getByText('Accepted by CBP')).toBeInTheDocument();
    expect(screen.getByText('BONDED CARRIER NOT ON FILE')).toBeInTheDocument();
    fireEvent.click(btn(/^send to cbp$/i)!);
    expect(transmitEvent).toHaveBeenCalledWith({ id: 'f1', eventId: 'e1' });
  });

  it('shows the status history', () => {
    renderPage(
      makeFiling({
        status: 'AUTHORIZED',
        cbpState: 'ON_FILE',
        history: [{ id: 'h1', status: 'AUTHORIZED', message: 'In-bond accepted by CBP', createdAt: NOW }],
      }),
      true,
    );
    expect(screen.getByRole('list', { name: 'Status history' })).toHaveTextContent('In-bond accepted by CBP');
  });
});

describe('InbondDetailPage with native sending off', () => {
  it.each(['READY', 'AUTHORIZED', 'CANCELLED', 'REJECTED'] as const)(
    'shows no CBP actions on %s',
    (status) => {
      renderPage(makeFiling({ status, rejectionReason: status === 'REJECTED' ? REJECTION : null }), false);
      expect(btn(/send to cbp/i)).toBeNull();
      expect(btn(/cancel at cbp/i)).toBeNull();
      expect(btn(/reopen/i)).toBeNull();
      expect(screen.queryByText(/CBP rejected this in-bond/)).toBeNull();
      expect(screen.queryByText('History')).toBeNull();
    },
  );

  it('keeps the transport-pending notice and event rows unchanged', () => {
    renderPage(makeFiling({ status: 'READY', events: [makeEvent()] }), false);
    expect(screen.getByText(/is not available yet/)).toBeInTheDocument();
    expect(screen.getByText('RECORDED')).toBeInTheDocument();
    expect(btn(/send/i)).toBeNull();
  });
});

describe('parseInbondRejection', () => {
  it('falls back to the raw text when it is not JSON', () => {
    expect(parseInbondRejection('QT95 REJECTED')).toEqual({ messages: [], raw: 'QT95 REJECTED' });
  });
  it('returns nothing for empty input', () => {
    expect(parseInbondRejection(null)).toEqual({ messages: [] });
  });
});

describe('inbondSendErrorMessage', () => {
  const err = (status: number, body: object) => Object.assign(new Error('x'), { status, body });
  it('has plain messages for the rollout and connection codes', () => {
    expect(inbondSendErrorMessage(err(403, { code: 'INBOND_NATIVE_OFF' }), 'f')).toMatch(/not switched on/);
    expect(inbondSendErrorMessage(err(503, { code: 'INBOND_NOT_CERTIFIED' }), 'f')).toMatch(/not switched on here yet/);
    expect(inbondSendErrorMessage(err(503, { code: 'CBP_NOT_CONNECTED' }), 'f')).toMatch(/connection to CBP is down/);
  });
  it("uses the server's text otherwise", () => {
    expect(inbondSendErrorMessage(err(409, { error: 'A delete is already waiting.' }), 'f')).toBe('A delete is already waiting.');
    expect(inbondSendErrorMessage({}, 'fallback')).toBe('fallback');
  });
});

describe('Form 7512', () => {
  it('is saved as the file the server sends', async () => {
    const file = { blob: new Blob(['%PDF-']), filename: '7512-123456785.pdf' };
    downloadPdf.mockResolvedValue(file);
    renderPage(makeFiling(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Form 7512' }));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(file.blob, file.filename));
    expect(downloadPdf).toHaveBeenCalledWith('f1');
  });

  it('says so when it cannot be made', async () => {
    downloadPdf.mockRejectedValue(new Error('Failed to make the 7512'));
    renderPage(makeFiling(), false);
    fireEvent.click(screen.getByRole('button', { name: 'Form 7512' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Failed to make the 7512'));
  });

  it('is not offered for a cancelled in-bond', () => {
    renderPage(makeFiling({ status: 'CANCELLED' }), true);
    expect(screen.queryByRole('button', { name: 'Form 7512' })).not.toBeInTheDocument();
  });
});

it('shows the next deadline', () => {
  renderPage(makeFiling({ status: 'AUTHORIZED' }), true, { kind: 'TRANSIT', due: '20270203', left: 3 });
  expect(screen.getByRole('region', { name: 'Next deadline' })).toHaveTextContent('Arrive by Feb 3, 2027: 3 days left');
});
