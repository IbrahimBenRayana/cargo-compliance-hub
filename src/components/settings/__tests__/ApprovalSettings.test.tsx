/** Who may change what needs approval, and who approves (docs/specs/filing-approval.md, rules 1, 2 and 8). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useAuthStore } from '@/hooks/useAuth';
import type { User } from '@/types/auth';
import { ApprovalSettings } from '../ApprovalSettings';

const { api, toast } = vi.hoisted(() => ({ api: { team: vi.fn(), change: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/api/client', () => ({ approvalsApi: api }));
vi.mock('sonner', () => ({ toast }));
// jsdom has no layout; the select scrolls its options into view and captures the pointer.
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.hasPointerCapture = vi.fn(() => false);
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const LEE = { id: 'r1', userId: 'lee', name: 'Lee Holder', isLicenceHolder: true, since: '2026-12-01T10:00:00Z' };
const ANA = { id: 'r2', userId: 'ana', name: 'Ana Helper', isLicenceHolder: false, since: '2026-12-02T10:00:00Z' };
const PEOPLE = [
  { userId: 'lee', name: 'Lee Holder', email: 'lee@example.test', missing: null },
  { userId: 'ana', name: 'Ana Helper', email: 'ana@example.test', missing: null },
  { userId: 'pat', name: 'Pat Third', email: 'pat@example.test', missing: null },
  { userId: 'vic', name: 'Vic Viewer', email: 'vic@example.test', missing: 'TWO_STEP_NEEDED' },
];
const NOBODY = { mayApprove: false, mayChange: false, mayTurnOn: false, twoStepNeeded: false };
const team = (over: object = {}) => ({ available: true, scope: 'OFF', emergencySend: false, legacyRoute: false, approvers: [], me: NOBODY, ...over });
const OWNER = team({ me: { ...NOBODY, mayTurnOn: true }, people: PEOPLE });
const HOLDER = team({ scope: 'ENTRIES', approvers: [{ ...LEE, email: 'lee@example.test', licenceNumber: '12345', twoStep: true }, { ...ANA, email: 'ana@example.test', licenceNumber: null, twoStep: false }], me: { ...NOBODY, mayApprove: true, mayChange: true }, people: PEOPLE });

const show = async (as: object) => {
  api.team.mockResolvedValue(as);
  api.change.mockResolvedValue(as);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><ApprovalSettings /></MemoryRouter></QueryClientProvider>);
  await screen.findByRole('heading', { name: 'What needs approval' });
};
const click = (name: string | RegExp, role = 'button') => fireEvent.click(screen.getByRole(role, { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const choose = async (label: string, option: RegExp) => {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'Enter' });
  fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' });
};
const answer = async (name: string) => fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name }));

beforeEach(() => { vi.clearAllMocks(); useAuthStore.setState({ user: { id: 'me', features: { approvals: true } } as unknown as User }); });
afterEach(() => { useAuthStore.setState({ user: null }); });

describe('approval settings', () => {
  it('are turned on by an owner who names the licence holder, after a question', async () => {
    await show(OWNER);
    expect(screen.queryByLabelText('Licence holder')).toBeNull();
    click('Entries, releases and in-bonds', 'radio');
    // Whether emergency sends are allowed is for the licence holder.
    expect(screen.queryByLabelText('Allow emergency sends')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await choose('Licence holder', /Lee Holder/);
    type('Broker licence number', ' 12345 ');
    click('Save');
    expect(await screen.findByText(/no entry, release or in-bond goes to CBP without approval.*Lee Holder becomes the licence holder/)).toBeInTheDocument();
    expect(api.change).not.toHaveBeenCalled();
    await answer('Turn on');
    await waitFor(() => expect(api.change).toHaveBeenCalledWith({ what: 'settings', body: { scope: 'ENTRIES', licenceHolder: { userId: 'lee', licenceNumber: '12345' } } }));
  });

  it('say why somebody cannot be named yet', async () => {
    await show(OWNER);
    click('Everything', 'radio');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Licence holder' }), { key: 'Enter' });
    expect(await screen.findByRole('option', { name: 'Vic Viewer, has to turn on two-step sign-in first' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('can only be read by everybody else, without licence numbers', async () => {
    await show(team({ scope: 'ALL', emergencySend: true, approvers: [LEE, ANA] }));
    expect(screen.getByText('Everything')).toBeInTheDocument();
    expect(screen.getByText('Emergency sends without approval are allowed.')).toBeInTheDocument();
    expect(screen.getByText('Only a licence holder can change this.')).toBeInTheDocument();
    for (const role of ['button', 'radio', 'checkbox']) expect(screen.queryByRole(role)).toBeNull();
  });

  it('a licence holder allows emergency sends without a question, and turns approvals off after one', async () => {
    await show(HOLDER);
    click('Allow emergency sends', 'checkbox');
    click('Save');
    await waitFor(() => expect(api.change).toHaveBeenCalledWith({ what: 'settings', body: { scope: 'ENTRIES', emergencySend: true } }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Nothing' })).toBeEnabled());
    click('Nothing', 'radio');
    click('Save');
    expect(await screen.findByText(/asked for or approved and not sent yet is cancelled\./)).toBeInTheDocument();
    await answer('Turn off');
    await waitFor(() => expect(api.change).toHaveBeenLastCalledWith({ what: 'settings', body: { scope: 'OFF' } }));
  });

  it('a licence holder names an approver from the people who are not one yet', async () => {
    await show(HOLDER);
    expect(screen.getByText('Cannot approve until two-step sign-in is on')).toBeInTheDocument();
    click('Name an approver');
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Person' }), { key: 'Enter' });
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Pat Third', 'Vic Viewer, has to turn on two-step sign-in first']);
    fireEvent.keyDown(screen.getByRole('option', { name: 'Pat Third' }), { key: 'Enter' });
    fireEvent.click(within(screen.getByRole('form', { name: 'Name an approver' })).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.change).toHaveBeenCalledWith({ what: 'name', body: { userId: 'pat', isLicenceHolder: false, licenceNumber: null } }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Name an approver' })).toBeNull());
  });

  it.each([
    ['a mistyped number', 'Lee Holder', () => type('Broker licence number', '54321'), { userId: 'lee', isLicenceHolder: true, licenceNumber: '54321' }],
    ['another role', 'Lee Holder', () => click('Licence holder', 'checkbox'), { userId: 'lee', isLicenceHolder: false, licenceNumber: null }],
  ])('corrects %s', async (_what, person, edit, body) => {
    await show(HOLDER);
    click(`Change ${person}`);
    const form = within(screen.getByRole('form', { name: `Change ${person}` }));
    expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
    edit();
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.change).toHaveBeenCalledWith({ what: 'name', body }));
  });

  it('says what a change of role ends', async () => {
    await show(HOLDER);
    click('Change Ana Helper');
    expect(screen.queryByText(/no longer counts/)).toBeNull();
    click('Licence holder', 'checkbox');
    expect(screen.getByText(/What Ana Helper approved and nobody sent yet no longer counts/)).toBeInTheDocument();
  });

  it('removes somebody after a question, and says what the server refuses', async () => {
    await show(HOLDER);
    api.change.mockRejectedValue(new Error('This is the only licence holder.'));
    click('Remove Lee Holder');
    expect(api.change).not.toHaveBeenCalled();
    await answer('Remove');
    await waitFor(() => expect(api.change).toHaveBeenCalledWith({ what: 'remove', id: 'r1' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This is the only licence holder.'));
    expect(screen.getByText('Lee Holder')).toBeInTheDocument();
  });

  it.each([
    [team({ scope: 'ALL' }), /No licence holder is left/],
    [team({ legacyRoute: true }), /legacy route/],
    [team({ scope: 'ALL', approvers: [LEE], me: { ...NOBODY, twoStepNeeded: true } }), /does not count until you/],
  ])('says what stands in the way (%#)', async (as, text) => {
    await show(as);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
