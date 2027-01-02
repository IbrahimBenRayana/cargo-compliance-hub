/**
 * BUG-020: when CBP's answer to an ISF lands, the shipment itself (status,
 * lifecycle, buttons) must refresh, not just the activity card.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { summarizeResponse } from '../../../server/src/services/cbp/responses';
import { entryAnswerPoll } from '@/hooks/useAbiDocument';
import { CbpTimeline, EntryCbpTimeline } from '../CbpTimeline';

const WARNING = 'so-25-warning-06110.txt';
const CANCELLED = 'so-26-23-cancelled-06110.txt';
const EXPECTED = ['23 Nov 1, 2026', '26 Nov 1, 2026', '25 Oct 25, 2026, 00:05'];

const { cbpActivity, entryActivity } = vi.hoisted(() => ({ cbpActivity: vi.fn(), entryActivity: vi.fn() }));
vi.mock('@/api/client', () => ({ filingsApi: { cbpActivity }, abiDocumentsApi: { cbpActivity: entryActivity } }));

const activity = (pendingAction: string | null, status: string) => ({
  filing: { id: 'f1', status, cbpState: 'NOT_ON_FILE', pendingAction, isfFilerCode: null, cbpTransactionId: null },
  transmissions: [],
});

describe('CbpTimeline (ISF)', () => {
  it('refreshes the shipment when CBP\'s answer lands', async () => {
    cbpActivity.mockResolvedValueOnce(activity('ADD', 'submitted')).mockResolvedValue(activity(null, 'rejected'));
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    render(<QueryClientProvider client={qc}><CbpTimeline filingId="f1" /></QueryClientProvider>);
    await waitFor(() => expect(cbpActivity).toHaveBeenCalledTimes(1));
    await qc.refetchQueries({ queryKey: ['filing', 'f1', 'cbp'] });
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['filing', 'f1'] }));
  });

  it('says whether a send CBP did not receive can be trusted to be missing', async () => {
    const tx = (id: string, inbound: object[]) => ({ id, environment: 'PROD', application: 'SF', action: 'A', status: 'NOT_RECEIVED', sentAt: null, respondedAt: null, createdAt: '2026-12-25T10:00:00Z', lastError: null, filerCode: 'S7P', userDataTag: id, inbound, answeredAfterAll: id === 'b' });
    cbpActivity.mockReset().mockResolvedValue({ ...activity(null, 'draft'), transmissions: [
      // Linked before our staff decided: about the version CBP already had.
      tx('a', [{ id: 'm1', application: 'SA', receivedAt: '2026-12-25T10:30:00Z', parsed: null, matchedEntityType: 'filing' }]),
      tx('b', []),
    ] });
    const { findByText } = render(<QueryClientProvider client={new QueryClient()}><CbpTimeline filingId="f1" /></QueryClientProvider>);
    expect(await findByText('CBP did not receive this')).toBeInTheDocument();
    expect(await findByText(/Do not send again yet/)).toBeInTheDocument();
  });

  it('does not refresh when nothing was pending', async () => {
    cbpActivity.mockReset().mockResolvedValue(activity(null, 'accepted'));
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    render(<QueryClientProvider client={qc}><CbpTimeline filingId="f1" /></QueryClientProvider>);
    await waitFor(() => expect(cbpActivity).toHaveBeenCalled());
    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['filing', 'f1'] });
  });
});

describe('CbpTimeline (ISF) when CBP never answers (BUG-022)', () => {
  it('says CBP has not answered and what to check, instead of "waiting"', async () => {
    const { findAllByText, findByText, queryByText } = await import('@testing-library/react').then((rtl) => {
      cbpActivity.mockReset().mockResolvedValue({
        filing: { id: 'f2', status: 'submitted', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', isfFilerCode: null, cbpTransactionId: null },
        transmissions: [{ id: 't1', environment: 'CERT', action: 'A', filerCode: 'QA1', status: 'SENT', sentAt: '2026-10-22T15:10:55Z', respondedAt: null, createdAt: '2026-10-22T15:10:55Z', lastError: null, isfTransactionNumber: null, inbound: [], overdue: true }],
      });
      return rtl.render(<QueryClientProvider client={new QueryClient()}><CbpTimeline filingId="f2" /></QueryClientProvider>);
    });
    expect((await findAllByText(/No answer from CBP/)).length).toBe(2); // badge + warning
    expect(await findByText(/approved for filer code QA1/i)).toBeInTheDocument();
    expect(queryByText(/Waiting for CBP/)).not.toBeInTheDocument();
  });
});

describe('waiting for CBP on an entry', () => {
  it.each([
    ['sent, no answer yet', { status: 'SENT', pendingAction: 'ADD' }, 10_000],
    ['sent again after a rejection', { status: 'REJECTED', pendingAction: 'ADD' }, 10_000],
    ['summary accepted, release still out', { status: 'ACCEPTED', pendingAction: null, releaseRequested: true, cargoReleaseStatus: null }, 30_000],
    ['both answered', { status: 'ACCEPTED', pendingAction: null, releaseRequested: true, cargoReleaseStatus: 'ACCEPTED' }, false],
    ['no release asked for', { status: 'ACCEPTED', pendingAction: null, releaseRequested: false, cargoReleaseStatus: null }, false],
    ['rejected', { status: 'REJECTED', pendingAction: null, releaseRequested: true, cargoReleaseStatus: null }, false],
    ['draft', { status: 'DRAFT', pendingAction: null, releaseRequested: true }, false],
    ['release sent before the summary, no answer yet', { status: 'DRAFT', pendingAction: null, cargoRelease: { pendingAction: 'ADD' } }, 10_000],
    ['not loaded', undefined, false],
  ])('%s', (_name, entry, every) => expect(entryAnswerPoll(entry)).toBe(every));
});

describe('EntryCbpTimeline', () => {
  // Rehearsal, Dec 25: opened after a resend, the page kept the old answer and never looked again.
  it('refreshes with its entry, so a resend shows at once', async () => {
    const at = (status: string, pendingAction: string | null) => ({
      entry: { id: 'd1', status, cbpState: 'NOT_ON_FILE', pendingAction, entryNumber: 'QA190000703', entrySummaryStatus: null, cargoReleaseStatus: null, releaseRequested: true }, transmissions: [],
    });
    entryActivity.mockReset().mockResolvedValueOnce(at('REJECTED', null)).mockResolvedValue(at('SENT', 'ADD'));
    const qc = new QueryClient();
    render(<QueryClientProvider client={qc}><EntryCbpTimeline entryId="d1" /></QueryClientProvider>);
    await waitFor(() => expect(entryActivity).toHaveBeenCalledTimes(1));
    await qc.invalidateQueries({ queryKey: ['abi-documents', 'd1'] });
    expect(entryActivity).toHaveBeenCalledTimes(2);
  });

  const show = (status: string, overdue: boolean, inbound: object[] = []) => {
    entryActivity.mockReset().mockResolvedValue({
      entry: { id: 'd1', status, cbpState: 'NOT_ON_FILE', pendingAction: null, entryNumber: 'QA190000703', entrySummaryStatus: null, cargoReleaseStatus: null, releaseRequested: true },
      transmissions: [{ id: 't1', environment: 'CERT', action: 'A', filerCode: 'QA1', status: 'SENT', sentAt: '2026-10-27T12:38:00Z', respondedAt: null, createdAt: '2026-10-27T12:38:00Z', lastError: null, inbound, overdue }],
    });
    return render(<QueryClientProvider client={new QueryClient()}><EntryCbpTimeline entryId="d1" /></QueryClientProvider>);
  };

  it('does not say a cancelled entry is waiting for CBP', async () => {
    const view = show('CANCELLED', false);
    expect(await view.findByText('Sent, not answered')).toBeInTheDocument();
    expect(view.queryByText(/waiting for CBP/i)).not.toBeInTheDocument();
  });

  it('never mentions an ISF deadline on an entry', async () => {
    const view = show('SENT', true);
    expect(await view.findByText(/approved for filer code QA1/)).toBeInTheDocument();
    expect(view.queryByText(/ISF deadline/)).not.toBeInTheDocument();
  });

  it('says which answer is missing when CBP answered only the release', async () => {
    const view = show('SENT', true, [{ id: 'm1', application: 'SX', receivedAt: '2026-10-27T12:40:00Z', matchedEntityType: 'abi_document', parsed: { application: 'SX', verdict: 'ACCEPTED', conditions: [], keys: {} } }]);
    expect(await view.findByText('No answer from CBP about the entry summary yet.')).toBeInTheDocument();
    expect(view.getByText(/Do not send it again/)).toBeInTheDocument();
    expect(view.queryByText(/client representative/)).not.toBeInTheDocument();
  });

  // The real SO notices CBP sent in certification, read by the server's own parser.
  const so = (file: string) => summarizeResponse('SO', readFileSync(resolve(process.cwd(), 'server/src/services/cbp/__tests__/fixtures', file), 'utf8').split('\n'));
  const activityOf = (entry: object, inbound: object[], status = 'SENT') => ({
    entry: { id: 'd1', status: 'SENT', cbpState: 'ON_FILE', pendingAction: null, entryNumber: 'QA190000703', entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: null, releaseRequested: true, ...entry },
    transmissions: [{ id: 't1', environment: 'CERT', action: 'A', filerCode: 'QA1', status, sentAt: '2026-10-24T12:38:00Z', respondedAt: null, createdAt: '2026-10-24T12:38:00Z', lastError: null, inbound, overdue: false }],
  });
  const showActivity = (a: object) => {
    entryActivity.mockReset().mockResolvedValue(a);
    return render(<QueryClientProvider client={new QueryClient()}><EntryCbpTimeline entryId="d1" /></QueryClientProvider>);
  };

  it('dates each CBP notice by CBP\'s own date and lists the newest first', async () => {
    const warning = { id: 'm1', application: 'SO', receivedAt: '2026-11-02T09:00:00Z', parsed: so(WARNING) };
    const cancelled = { id: 'm2', application: 'SO', receivedAt: '2026-11-02T08:00:00Z', parsed: so(CANCELLED) };
    const view = showActivity(activityOf({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' }, [warning, cancelled]));
    await view.findByText('CBP activity');
    const rows = (await view.findAllByRole('listitem')).filter((li) => li.querySelector('time') && !li.querySelector('li'));
    expect(rows.map((li) => `${li.querySelector('[data-code]')!.textContent} ${li.querySelector('time')!.textContent}`)).toEqual(EXPECTED);
    // The date shows once, not again inside CBP's text.
    expect(view.container.textContent).not.toMatch(/From CBP,/);
  });

  it('links a notice that asks for a document to where one is sent, once that is open', async () => {
    const c = (source: string, code: string) => ({ source, code, narrative: `${source} ${code}`, date: '122826', blocking: false, audience: 'filer' });
    const conditions = [c('entry-summary-status', '2'), c('entry-summary-status', '3'), c('cargo-release-status', '84'), c('cargo-release-status', '98')];
    entryActivity.mockReset().mockResolvedValue(activityOf({}, [{ id: 'm1', application: 'SO', receivedAt: '2026-12-28T08:00:00Z', parsed: { application: 'SO', verdict: 'INFO', keys: {}, conditions } }]));
    const page = (documents: boolean) => render(<MemoryRouter initialEntries={['/abi-documents/d1']}><QueryClientProvider client={new QueryClient()}><EntryCbpTimeline entryId="d1" documents={documents} /></QueryClientProvider></MemoryRouter>);
    const on = page(true);
    expect((await on.findAllByRole('link', { name: 'Send documents' })).map((a) => a.getAttribute('href'))).toEqual(Array(2).fill('/abi-documents/d1#documents'));
    on.unmount();
    const off = page(false);
    await off.findByText('CBP activity');
    expect(off.queryByRole('link', { name: 'Send documents' })).toBeNull();
  });

  it('keeps the errors of one answer in the order CBP listed them', async () => {
    const c = (code: string) => ({ source: 'entry-summary', code, severity: 'F', narrative: code, blocking: true, audience: 'filer' });
    const parsed = { application: 'AX', verdict: 'REJECTED', keys: {}, conditions: [c('407'), c('433')] };
    const view = showActivity(activityOf({ status: 'REJECTED' }, [{ id: 'm1', application: 'AX', receivedAt: '2026-10-25T08:00:00Z', parsed }], 'REJECTED'));
    await view.findByText('CBP activity');
    expect([...view.container.querySelectorAll('[data-code]')].map((e) => e.textContent)).toEqual(['407', '433']);
  });

  it('says CBP cancelled an entry that CBP cancelled', async () => {
    const view = showActivity(activityOf({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' }, [{ id: 'm2', application: 'SO', receivedAt: '2026-11-02T08:00:00Z', parsed: so(CANCELLED) }]));
    expect(await view.findByText('Cancelled by CBP')).toBeInTheDocument();
    expect(view.queryByText('Sent, not answered')).not.toBeInTheDocument();
  });

  it('keeps CBP\'s acceptance on the record when CBP cancels later', async () => {
    const view = showActivity(activityOf({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' }, [{ id: 'm2', application: 'SO', receivedAt: '2026-11-02T08:00:00Z', parsed: so(CANCELLED) }], 'ACCEPTED'));
    expect(await view.findByText('Accepted, then cancelled by CBP')).toBeInTheDocument();
  });

  it('says what CBP did to a summary after accepting it, and not of a notice from before', async () => {
    const ax = { id: 'ax', application: 'AX', receivedAt: '2026-10-25T10:00:00Z', matchedEntityType: 'abi_document', parsed: { application: 'AX', verdict: 'ACCEPTED', conditions: [], keys: {} } };
    const uc = (code: string, receivedAt: string) => ({ id: code, application: 'UC', receivedAt, matchedEntityType: 'abi_document', parsed: { application: 'UC', verdict: 'INFO', keys: {}, conditions: [{ source: 'entry-summary-status', code, narrative: 'NOTICE', blocking: true, audience: 'filer' }] } });
    for (const [code, text] of [['4', 'rejected'], ['5', 'inactivated'], ['6', 'cancelled']]) {
      const view = showActivity(activityOf({ entrySummaryStatus: 'REJECTED' }, [ax, uc(code, '2026-10-26T10:00:00Z')], 'ACCEPTED'));
      expect(await view.findByText(`Accepted, then ${text} by CBP`)).toBeInTheDocument();
      view.unmount();
    }
    const ended = showActivity(activityOf({ entrySummaryStatus: 'CANCELLED' }, [ax, uc('6', '2026-10-26T10:00:00Z'), uc('4', '2026-10-27T10:00:00Z')], 'ACCEPTED'));
    expect(await ended.findByText('Accepted, then cancelled by CBP')).toBeInTheDocument();
    ended.unmount();
    const uncertain = showActivity(activityOf({ status: 'ACCEPTED', onFileUncertain: true }, [ax], 'ACCEPTED'));
    expect(await uncertain.findByText('Summary may be deleted')).toBeInTheDocument();
    expect(uncertain.queryByText('Summary accepted')).not.toBeInTheDocument();
    uncertain.unmount();
    const view = showActivity(activityOf({}, [uc('4', '2026-10-24T10:00:00Z'), ax], 'ACCEPTED'));
    expect(await view.findByText('Accepted by CBP')).toBeInTheDocument();
  });

  it('explains what CBP did to an accepted summary, also when the page explains another error above', async () => {
    const e1 = 'E141110003102926'.padEnd(50) + 'S7P  00006102';
    const parsed = summarizeResponse('UC', ['A1101S7P', 'B1101S7P  UC', e1.padEnd(80), 'E3SEND THE CORRECT CLASS'.padEnd(80), 'Y1101S7P  UC', 'Z1101S7P']);
    entryActivity.mockReset().mockResolvedValue(activityOf({ status: 'ACCEPTED' }, [{ id: 'm1', application: 'UC', receivedAt: '2026-10-30T08:00:00Z', parsed }], 'ACCEPTED'));
    const view = render(<QueryClientProvider client={new QueryClient()}><EntryCbpTimeline entryId="d1" explainedAbove /></QueryClientProvider>);
    expect(await view.findByText('Entry summary rejected/PSC rejected')).toBeInTheDocument();
    expect(view.getByText(/2 working days.*Classification.*SEND THE CORRECT CLASS/)).toBeInTheDocument();
    expect(view.getByText('Oct 29, 2026')).toBeInTheDocument();
  });

  it('explains a warning on an accepted entry in plain words', async () => {
    const parsed = { application: 'AX', verdict: 'ACCEPTED', keys: {}, conditions: [{ source: 'entry-summary', code: '897', severity: 'I', narrative: 'BROKER NOT CTPAT', explanation: 'record 15 pos 3', blocking: false, audience: 'filer' }] };
    const view = showActivity(activityOf({ status: 'ACCEPTED' }, [{ id: 'm1', application: 'AX', receivedAt: '2026-10-25T08:00:00Z', parsed }], 'ACCEPTED'));
    expect(await view.findByText(/From May 6, 2027 it rejects the entry/)).toBeInTheDocument();
    expect(view.queryByText(/record 15 pos 3/)).not.toBeInTheDocument();
  });
});
