/** Approval before a filing goes to CBP: ISF, several at once, in-bond and air. */
import { onWarningsQuestion } from '@/lib/sendWarnings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import { HouseAwbDetail } from '@/components/air-manifest/HouseAwbDetail';
import { useAuthStore } from '@/hooks/useAuth';
import { unsentLines } from '@/lib/sendErrors';
import type { User } from '@/types/auth';
import InbondDetailPage from '../InbondDetailPage';
import ShipmentDetails from '../ShipmentDetails';

const { isf, inbond, air, approvals } = vi.hoisted(() => ({
  isf: { get: vi.fn(), submit: vi.fn(), amend: vi.fn(), cancel: vi.fn(), validate: vi.fn() },
  inbond: { get: vi.fn(), transmit: vi.fn(), cancel: vi.fn(), transmitEvent: vi.fn() },
  air: { get: vi.fn(), send: vi.fn() },
  approvals: { team: vi.fn(), queue: vi.fn(), history: vi.fn(), decide: vi.fn() },
}));
vi.mock('@/api/client', async (original) => {
  const never = () => new Promise(() => {});
  const real = await original<Record<string, unknown>>();
  const quiet = Object.fromEntries(Object.entries(real).map(([k, v]) => [k, k.endsWith('Api') ? new Proxy({}, { get: () => never }) : v]));
  const some = (api: object) => new Proxy(api, { get: (t, k) => (t as Record<string | symbol, unknown>)[k] ?? never });
  return {
    ...quiet, filingsApi: some(isf), inbondApi: some(inbond), airManifestApi: some(air), approvalsApi: approvals,
    organizationApi: some({ cbpIdentity: async () => ({ cbp: { filerCode: null, isfFilerModeDefault: 'SIGMA', sigmaFilerCode: 'S7P', environment: 'CERT' } }) }),
  };
});

const row = (over: object = {}) => ({
  id: 'r1', entityType: 'filing', entityId: 'f1', action: 'SEND', kind: 'REQUESTED', status: 'REQUESTED', requestedById: 'clerk', requestedByName: 'Cleo Clerk', requestedAt: '2026-12-01T10:00:00Z',
  decidedByName: null, decidedAt: null, note: null, endedWhy: null, reviewedByName: null, reviewedAt: null, outcome: null, warnings: [], duplicateReason: null, problem: null, proposed: null, ...over,
});
const APPROVED = { status: 'APPROVED', decidedByName: 'Lee Holder', decidedAt: '2026-12-01T11:00:00Z' };
const refused = (code: string, error = 'No.') => Object.assign(new Error(error), { status: 409, body: { code, error } });
const team = (mayApprove: boolean, over: object = {}) => approvals.team.mockResolvedValue({ scope: 'ALL', emergencySend: false, approvers: [{ id: 'a1', userId: 'lee', name: 'Lee Holder', isLicenceHolder: true }], me: { mayApprove }, ...over });
const wrap = (node: React.ReactNode, at = '/') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><MemoryRouter initialEntries={[at]}>{node}</MemoryRouter></TooltipProvider></QueryClientProvider>);
const history = (rows: object[]) => approvals.history.mockResolvedValue({ data: rows });
const button = (name: string) => screen.findByRole('button', { name });
/** In the open question. */
const answer = async (name: string) => {
  const b = await within(await screen.findByRole('alertdialog')).findByRole('button', { name });
  await waitFor(() => expect(b).toBeEnabled());
  fireEvent.click(b);
};
const closed = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

beforeEach(() => {
  Object.values({ a: isf, b: inbond, c: air, d: approvals }).forEach((api) => Object.values(api).forEach((f) => f.mockReset()));
  approvals.decide.mockResolvedValue({});
  history([]);
  useAuthStore.setState({ user: { id: 'clerk', features: { approvals: true } } as unknown as User });
  team(false);
});
afterEach(() => { cleanup(); useAuthStore.setState({ user: null }); });

describe('an ISF', () => {
  const show = async (rows: object[], over: object = {}) => {
    isf.get.mockResolvedValue({
      id: 'f1', version: 4, filingType: 'ISF-10', status: 'rejected', cbpState: 'NOT_ON_FILE', masterBol: 'MAEU1', houseBol: 'HBL1', importerName: 'Acme Imports',
      commodities: [], containers: [], cutoff: null, createdAt: '2025-12-01T00:00:00.000Z', statusHistory: [], ...over,
    });
    history(rows);
    wrap(<Routes><Route path="/shipments/:id" element={<ShipmentDetails />} /></Routes>, '/shipments/f1');
    await screen.findByRole('heading', { level: 1 });
    if (rows.length) await screen.findByRole('heading', { name: 'Approval' });
  };
  const onFile = { status: 'accepted', cbpState: 'ON_FILE' };
  const proposed = { edits: { vesselName: 'NEW VESSEL', estimatedArrival: '2026-09-15' }, held: { filingType: 'ISF-10', vesselName: 'OLD VESSEL', estimatedArrival: '2026-09-10T00:00:00.000Z' } };

  it('asks for approval, and then waits without a send button', async () => {
    isf.submit.mockRejectedValue(refused('APPROVAL_REQUESTED'));
    await show([]);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Ask for approval' }))[0]);
    history([row()]);
    await answer('Ask for approval');
    await waitFor(() => expect(isf.submit).toHaveBeenCalledWith('f1', expect.objectContaining({ version: 4 }), { askApproval: true }));
    await closed();
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    for (const name of ['Resubmit', 'Ask for approval']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('shows the approver what a correction changes, and sends exactly that', async () => {
    team(true);
    isf.amend.mockResolvedValue({});
    await show([row({ action: 'CORRECT', proposed })], onFile);
    const changes = within(screen.getByRole('region', { name: 'Proposed changes' }));
    expect(changes.getByText('Vessel').nextElementSibling).toHaveTextContent('Was OLD VESSELNow NEW VESSEL');
    expect(changes.getByText('Est. arrival date').nextElementSibling).toHaveTextContent('Was 2026-09-10Now 2026-09-15');
    fireEvent.click(await button('Approve and send'));
    await answer('Approve and send');
    await waitFor(() => expect(isf.amend).toHaveBeenCalledWith('f1', expect.objectContaining({ ...proposed.edits, version: 4 }), {}));
    await closed();
  });

  it('keeps the question open when the approval does not cover the correction any more', async () => {
    isf.amend.mockRejectedValueOnce(refused('APPROVAL_OUTDATED', 'No longer what was approved.')).mockRejectedValueOnce(refused('APPROVAL_REQUESTED'));
    await show([row({ action: 'CORRECT', proposed, ...APPROVED })], onFile);
    fireEvent.click(await button('Send to CBP'));
    await answer('Send to CBP');
    expect(await screen.findByRole('alert')).toHaveTextContent('No longer what was approved.');
    await answer('Ask for approval');
    await waitFor(() => expect(isf.amend).toHaveBeenLastCalledWith('f1', expect.objectContaining(proposed.edits), { askApproval: true }));
    await closed();
  });

  it('asks before it is cancelled at CBP, but not to discard a draft', async () => {
    isf.cancel.mockRejectedValueOnce(refused('APPROVAL_REQUESTED'));
    await show([row({ action: 'CANCEL' })], onFile);
    expect(screen.getByText(/asked for approval to delete it at CBP/)).toBeInTheDocument();
    cleanup();
    await show([], { status: 'draft' });
    const more = await button('More actions');
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Cancel Filing' }));
    isf.cancel.mockResolvedValue({});
    await answer('Confirm Cancellation');
    await waitFor(() => expect(isf.cancel).toHaveBeenLastCalledWith('f1', undefined, undefined));
  });

  it('is sent as before while only entries need approval', async () => {
    team(false, { scope: 'ENTRIES' });
    isf.submit.mockResolvedValue({});
    await show([]);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Resubmit' }))[0]);
    await answer('Send to CBP');
    await waitFor(() => expect(isf.submit).toHaveBeenCalledWith('f1', expect.anything(), {}));
  });
});

describe('several ISFs at once', () => {
  const result = (filingId: string, over: object) => ({ filingId, bol: filingId.toUpperCase(), success: false, error: 'No.', ...over });
  const answerOf = (results: Array<{ success: boolean }>) => ({ submitted: results.filter((r) => r.success).length, failed: results.filter((r) => !r.success).length, skipped: 0, skippedIds: [], results });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetched = vi.fn();
  const bodies = () => fetched.mock.calls.map(([, init]) => JSON.parse(init.body));
  const submit = async (ask: boolean) => (await vi.importActual<typeof import('@/api/client')>('@/api/client')).bulkApi.submit([{ id: 'a', version: 1 }, { id: 'b', version: 2 }, { id: 'c', version: 3 }], ask);
  const first = [{ filingId: 'a', bol: 'A', success: true }, result('b', { code: 'APPROVAL_NEEDED' }), result('c', { code: 'ISF_DATA_INCOMPLETE' })];
  beforeEach(() => { fetched.mockReset(); vi.stubGlobal('fetch', fetched); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends what is approved and asks for the ones that need it', async () => {
    fetched.mockResolvedValueOnce(reply(200, answerOf(first))).mockResolvedValueOnce(reply(200, answerOf([result('b', { code: 'APPROVAL_REQUESTED' })])));
    const out = await submit(true);
    expect(out).toMatchObject({ submitted: 1, asked: 1, failed: 1 });
    expect(bodies()[0]).not.toHaveProperty('askApproval');
    expect(bodies()[1]).toMatchObject({ askApproval: true, filingIds: ['b'], versions: { b: 2 } });
    expect(unsentLines(out.results)).toBe('C: No.');
  });

  it.each([[true, { several: true, askApproval: true }], [false, { several: true }]])('after a warning says what the answer does, and marks it as one of several (asking: %s)', async (asking, marks) => {
    const questions: unknown[] = [];
    const stop = onWarningsQuestion((q) => { if (q) { questions.push(q.asking); q.answer(true); } });
    fetched.mockResolvedValueOnce(reply(200, answerOf([result('a', { code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings: [{ code: 'POWER_EXPIRED', message: 'Expired.' }] })])))
      .mockResolvedValueOnce(reply(409, { code: 'APPROVAL_REQUESTED', error: 'Asked.' }));
    await submit(asking);
    stop();
    expect(questions).toEqual([asking]);
    expect(bodies()[1]).toMatchObject(marks);
    expect('askApproval' in bodies()[1]).toBe(asking);
  });

  it('only lists them for somebody who may approve, and when asking fails', async () => {
    fetched.mockResolvedValueOnce(reply(200, answerOf(first)));
    expect(await submit(false)).toMatchObject({ submitted: 1, asked: 0, failed: 2 });
    expect(fetched).toHaveBeenCalledTimes(1);
    fetched.mockResolvedValueOnce(reply(200, answerOf(first))).mockResolvedValueOnce(reply(500, {}));
    expect(await submit(true)).toMatchObject({ submitted: 1, asked: 0, failed: 2 });
  });
});

describe('an in-bond', () => {
  const event = { id: 'e1', inbondFilingId: 'f1', action: 'ARRIVE_INBOND', status: 'RECORDED', payload: {}, occurredAt: '2026-12-01T10:00:00Z', createdAt: '2026-12-01T10:00:00Z', wireText: null, rejectionReason: null, respondedAt: null };
  const show = async (rows: object[], over: object = {}) => {
    inbond.get.mockResolvedValue({ nativeEnabled: true, filing: { id: 'f1', version: 1, entryType: '61', status: 'READY', cbpState: 'NOT_ON_FILE', inbondNumber: '123456789', pendingAction: null, payload: {}, events: [], history: [], createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...over } });
    history(rows);
    wrap(<Routes><Route path="/inbond/:id" element={<InbondDetailPage />} /></Routes>, '/inbond/f1');
    await screen.findByRole('heading', { level: 1 });
  };

  it('asks for approval instead of sending', async () => {
    inbond.transmit.mockRejectedValue(refused('APPROVAL_REQUESTED'));
    await show([]);
    fireEvent.click(await button('Ask for approval'));
    expect(inbond.transmit).not.toHaveBeenCalled();
    await answer('Ask for approval');
    await waitFor(() => expect(inbond.transmit).toHaveBeenCalledWith('f1', expect.anything(), { askApproval: true }));
    await closed();
  });

  it('sends an approved event from its approval, and has no second button for it', async () => {
    inbond.transmitEvent.mockResolvedValue({ outcome: 'SENT' });
    await show([row({ entityType: 'inbond_event', entityId: 'e1', action: 'EVENT', ...APPROVED, proposed: { event: { action: 'ARRIVE_INBOND', occurredAt: event.occurredAt } } })], { status: 'AUTHORIZED', cbpState: 'ON_FILE', events: [event] });
    await screen.findByText(/It can go to CBP/);
    expect(screen.getAllByRole('button', { name: 'Send to CBP' })).toHaveLength(1);
    fireEvent.click(await button('Send to CBP'));
    await answer('Send to CBP');
    await waitFor(() => expect(inbond.transmitEvent).toHaveBeenCalledWith('f1', 'e1', {}));
  });
});

describe('an air waybill', () => {
  const show = async (rows: object[], allowedActions: string[]) => {
    air.get.mockResolvedValue({ data: { id: 'w1', version: 1, status: 'ON_FILE', aceRecord: true, mawbPrefix: '001', mawbSerial: '12345675', hawbNumber: 'H1', payload: {}, events: [], carrierDetail: null, lastErrors: null }, allowedActions, preview: { action: 'FRC', lines: [], issues: [], warnings: [] } });
    history(rows);
    wrap(<HouseAwbDetail id="w1" />);
    await screen.findByRole('heading', { name: 'Actions' });
  };

  it('needs approval for an amendment, not for a status question', async () => {
    air.send.mockResolvedValueOnce({ transmissionStatus: 'SENT' }).mockRejectedValueOnce(refused('APPROVAL_REQUESTED'));
    await show([], ['FRC', 'FSQ']);
    await waitFor(async () => expect(await button('Send amendment')).toBeEnabled());
    fireEvent.click(await button('Ask CBP for status'));
    await waitFor(() => expect(air.send).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await button('Send amendment')).toBeEnabled());
    fireEvent.click(await button('Send amendment'));
    await answer('Ask for approval');
    await waitFor(() => expect(air.send).toHaveBeenLastCalledWith('w1', expect.objectContaining({ action: 'FRC', amendment: { code: '03' }, askApproval: true })));
    await closed();
  });

  it('sends the approved amendment with the reason it was approved with', async () => {
    air.send.mockResolvedValue({ transmissionStatus: 'SENT' });
    await show([row({ entityType: 'air_house_waybill', entityId: 'w1', action: 'CORRECT', ...APPROVED, proposed: { amendment: '16' } })], ['FRC', 'FSQ']);
    expect(await screen.findByText(/16 · Error in quantity/, { selector: 'p' })).toBeInTheDocument();
    fireEvent.click(await button('Send to CBP'));
    await answer('Send amendment');
    await waitFor(() => expect(air.send).toHaveBeenCalledWith('w1', expect.objectContaining({ action: 'FRC', amendment: { code: '16' } })));
  });
});
