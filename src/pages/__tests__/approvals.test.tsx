/** Approval before a filing goes to CBP, on the entry page and in the queue. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { useSendApproval } from '@/hooks/useApprovals';
import { useAuthStore } from '@/hooks/useAuth';
import { ApprovalQueue } from '@/components/approvals/ApprovalQueue';
import type { User } from '@/types/auth';
import ABIDocumentDetailPage from '../ABIDocumentDetailPage';

const { api, approvals } = vi.hoisted(() => ({
  api: { get: vi.fn(), estimateDuty: vi.fn(), cbpActivity: vi.fn(), send: vi.fn(), sendRelease: vi.fn(), cbpAction: vi.fn() },
  approvals: { team: vi.fn(), queue: vi.fn(), history: vi.fn(), decide: vi.fn() },
}));
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), abiDocumentsApi: api, approvalsApi: approvals, organizationApi: { cbpIdentity: async () => ({ cbp: { environment: 'CERT' } }) } }));
vi.mock('@/components/shipment-detail/usePortName', () => ({ usePortName: () => null }));

const doc = (over: object = {}) => ({ id: 'e1', version: 3, status: 'DRAFT', cbpState: 'NOT_ON_FILE', lastTransmissionId: null, pendingAction: null, entryNumber: 'QA190000703', entryType: '01', createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-01T10:00:00Z', payload: {}, ...over });
const row = (over: object = {}) => ({
  id: 'r1', entityType: 'abi_document', entityId: 'e1', action: 'SEND', kind: 'REQUESTED', status: 'REQUESTED', requestedById: 'clerk', requestedByName: 'Cleo Clerk', requestedAt: '2026-12-01T10:00:00Z',
  decidedByName: null, decidedAt: null, note: null, endedWhy: null, reviewedByName: null, reviewedAt: null, outcome: null, warnings: [], duplicateReason: null, problem: null, ...over,
});
const APPROVED = { status: 'APPROVED', decidedByName: 'Lee Holder', decidedAt: '2026-12-01T11:00:00Z' };
const refused = (code: string, error = 'No.', more = {}) => Object.assign(new Error(error), { status: 409, body: { code, error, ...more } });
const user = (id: string, on = true) => useAuthStore.setState({ user: { id, features: { approvals: on } } as unknown as User });
const team = (mayApprove: boolean, over: object = {}) => approvals.team.mockResolvedValue({ scope: 'ENTRIES', emergencySend: false, approvers: [{ id: 'a1', userId: 'lee', name: 'Lee Holder', isLicenceHolder: true }], me: { mayApprove }, ...over });
const wrap = (node: React.ReactNode, at = '/') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[at]}>{node}</MemoryRouter></QueryClientProvider>);
const show = async (rows: object[] = [], over: object = {}) => {
  api.get.mockResolvedValue({ data: doc(over) });
  approvals.history.mockResolvedValue({ data: rows });
  wrap(<Routes><Route path="/abi-documents/:id" element={<ABIDocumentDetailPage />} /></Routes>, '/abi-documents/e1');
  await screen.findByRole('heading', { level: 1 });
  if (rows.length) await screen.findByRole('heading', { name: 'Approval' });
};
const button = (name: string) => screen.findByRole('button', { name });
const press = async (name: string) => fireEvent.click(await button(name));
const dialog = () => screen.findByRole('alertdialog');

beforeEach(() => {
  Object.values({ ...api, ...approvals }).forEach((f) => f.mockReset());
  api.estimateDuty.mockResolvedValue({ data: { estimable: false, issues: [] } });
  api.cbpActivity.mockResolvedValue({ entry: { id: 'e1', status: 'DRAFT', pendingAction: null }, transmissions: [] });
  approvals.decide.mockResolvedValue({});
  user('clerk');
  team(false);
});
afterEach(() => { cleanup(); useAuthStore.setState({ user: null }); });

describe('somebody who prepares', () => {
  it('asks for approval instead of sending, also past a warning', async () => {
    api.send.mockRejectedValueOnce(refused('CBP_WARNINGS_UNACKNOWLEDGED', 'x', { warnings: [{ code: 'POWER_EXPIRED', message: 'The power of attorney expired.' }] })).mockRejectedValueOnce(refused('APPROVAL_REQUESTED'));
    await show();
    await press('Ask for approval');
    const q = within(await dialog());
    expect(q.getByText(/Lee Holder can approve it/)).toBeInTheDocument();
    expect(q.queryByLabelText('Send now without approval')).toBeNull();
    fireEvent.click(q.getByRole('button', { name: 'Ask for approval' }));
    fireEvent.click(await screen.findByLabelText(/ask for approval anyway/));
    await press('Ask for approval');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send.mock.calls.map((c) => c[3])).toEqual([{ askApproval: true }, { askApproval: true }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('waits once it is asked for: no send button, and can withdraw it', async () => {
    await show([row()]);
    expect(screen.getByText('Waiting for approval')).toBeInTheDocument();
    for (const name of ['Transmit to CBP', 'Ask for approval', 'Approve', 'Send without approval']) expect(screen.queryByRole('button', { name })).toBeNull();
    await press('Withdraw');
    await waitFor(() => expect(approvals.decide).toHaveBeenCalledWith('r1', 'withdraw', undefined, expect.anything()));
  });

  it('sends what is approved as always', async () => {
    api.send.mockResolvedValue({ data: doc() });
    await show([row(APPROVED)]);
    await press('Send to CBP');
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Transmit' }));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('e1', undefined, expect.objectContaining({ version: 3 }), {}));
  });

  it('is told when the approval does not cover it any more, and can ask right there', async () => {
    api.send.mockRejectedValueOnce(refused('APPROVAL_OUTDATED', 'What would go to CBP is no longer what was approved.')).mockRejectedValueOnce(refused('APPROVAL_REQUESTED'));
    await show([row(APPROVED)]);
    await press('Send to CBP');
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Transmit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer what was approved');
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Ask for approval' }));
    await waitFor(() => expect(api.send).toHaveBeenLastCalledWith('e1', undefined, expect.anything(), { askApproval: true }));
  });

  it('asks again after a change', async () => {
    await show([row({ ...APPROVED, problem: 'CHANGED' })]);
    expect(screen.getByText(/Changed since/)).toBeInTheDocument();
    expect(await button('Ask for approval')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Send to CBP' })).toBeNull();
  });

  it('sends without approval only where allowed, and with a reason', async () => {
    team(false, { emergencySend: true });
    api.send.mockResolvedValue({ data: doc() });
    await show();
    await press('Ask for approval');
    const q = within(await dialog());
    fireEvent.click(q.getByLabelText('Send now without approval'));
    const go = q.getByRole('button', { name: 'Send without approval' });
    expect(go).toBeDisabled();
    fireEvent.change(q.getByLabelText('Why it cannot wait'), { target: { value: ' Vessel loads tonight ' } });
    fireEvent.click(go);
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('e1', undefined, expect.anything(), { emergencyReason: 'Vessel loads tonight' }));
  });
});

describe('an approver', () => {
  beforeEach(() => { user('lee'); team(true); });

  it('sees the warnings and the reason, and approves or sends back with a note', async () => {
    await show([row({ warnings: ['The power of attorney expired.'], duplicateReason: 'Split shipment' })]);
    expect(screen.getByText('The power of attorney expired.')).toBeInTheDocument();
    expect(screen.getByText('Split shipment')).toBeInTheDocument();
    await press('Approve');
    await waitFor(() => expect(approvals.decide).toHaveBeenCalledWith('r1', 'approve', undefined, expect.objectContaining({ version: 3 })));
    fireEvent.click(await button('Send back'));
    expect(await button('Send back')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What has to change'), { target: { value: 'Check the value' } });
    await press('Send back');
    await waitFor(() => expect(approvals.decide).toHaveBeenLastCalledWith('r1', 'send-back', 'Check the value', expect.anything()));
  });

  it('cannot approve what was changed since', async () => {
    await show([row({ problem: 'CHANGED' })]);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve and send' })).toBeNull();
    expect(await button('Send back')).toBeEnabled();
  });

  it('sends a correction or deletion from where it was asked for', async () => {
    api.cbpAction.mockResolvedValue({});
    await show([row({ action: 'CANCEL' })], { status: 'ACCEPTED', cbpState: 'ON_FILE', lastTransmissionId: 't1' });
    await press('Approve and send');
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Approve and send' }));
    await waitFor(() => expect(api.cbpAction).toHaveBeenCalledWith('e1', 'DELETE', undefined, expect.anything(), {}));
  });

  it('reviews an emergency send of somebody else, not their own', async () => {
    const emergency = { kind: 'EMERGENCY', status: 'USED', note: 'Vessel loads tonight', outcome: 'SENT' };
    await show([row(emergency), row({ ...emergency, id: 'r2', requestedById: 'lee' })]);
    expect(screen.getAllByRole('button', { name: 'Mark as reviewed' })).toHaveLength(1);
    await press('Mark as reviewed');
    await waitFor(() => expect(approvals.decide).toHaveBeenCalledWith('r1', 'review', undefined, expect.anything()));
  });
});

it('with approvals off everything is as before, and nothing is asked of the server', async () => {
  user('clerk', false);
  api.send.mockResolvedValue({ data: doc() });
  await show();
  await press('Transmit to CBP');
  fireEvent.click(within(await dialog()).getByRole('button', { name: 'Transmit' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(approvals.team).not.toHaveBeenCalled();
  expect(approvals.history).not.toHaveBeenCalled();
});

describe('a page loaded before approvals were turned on', () => {
  it('says why nothing was sent, and reads again who the person is', async () => {
    user('clerk', false); team(false);
    const toasts = vi.spyOn(toast, 'error');
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const { result } = renderHook(() => useSendApproval('abi_document', 'e1', 'SEND'), { wrapper: ({ children }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider> });
    let answer: unknown;
    act(() => { answer = result.current.answered(refused('APPROVAL_NEEDED', 'This filing needs approval.')); });
    expect(answer).toBe('again');
    expect(toasts).toHaveBeenCalledWith('This filing needs approval.');
    expect(spy).toHaveBeenCalledWith({ queryKey: ['currentUser'] });
  });
});

describe('the queue', () => {
  const queued = (over: object) => ({ ...row(over), label: 'Entry QA1-9000070-3', importer: 'Harbor Tools LLC', linkUrl: '/abi-documents/e1', ...over });
  it('groups what waits, with emergency sends first', async () => {
    user('lee'); team(true);
    approvals.queue.mockResolvedValue({ more: false, data: [queued({}), queued({ id: 'r2', kind: 'EMERGENCY', status: 'USED', note: 'Vessel loads tonight', outcome: 'FAILED' }), queued({ id: 'r3', status: 'RETURNED', decidedByName: 'Ana Boss', note: 'Check the value' })] });
    wrap(<ApprovalQueue />);
    await screen.findByText('Waiting for approval');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Sent without approval, to review1', 'Waiting for approval1', 'Sent back1']);
    expect(screen.getByText(/The message never left/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark Entry QA1-9000070-3 as reviewed' }));
    await waitFor(() => expect(approvals.decide).toHaveBeenCalledWith('r2', 'review', undefined, expect.anything()));
  });
  it('keeps apart what no longer counts, whether approved or only asked for', async () => {
    user('lee'); team(true);
    approvals.queue.mockResolvedValue({ more: false, data: [queued({ problem: 'CHANGED' }), queued({ id: 'r2', ...APPROVED, problem: 'APPROVER_GONE' })] });
    wrap(<ApprovalQueue />);
    expect((await screen.findAllByRole('heading', { level: 2 })).map((h) => h.textContent)).toEqual(['Needs approval again2']);
  });
  it('says when there is nothing, and when it could not load', async () => {
    approvals.queue.mockResolvedValue({ more: false, data: [] });
    wrap(<ApprovalQueue />);
    expect(await screen.findByText('Nothing waits for approval.')).toBeInTheDocument();
    cleanup();
    approvals.queue.mockRejectedValue(new Error('x'));
    wrap(<ApprovalQueue />);
    expect(await screen.findByText('We could not load the approvals.')).toBeInTheDocument();
  });
});
