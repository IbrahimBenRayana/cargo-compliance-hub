import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { bulkApi, filingsApi } from '@/api/client';
import { SameBillDialog } from '../SameBillDialog';
import { SendWarningsDialog } from '../SendWarningsDialog';

const EXPIRED = { code: 'POWER_EXPIRED', message: 'The power of attorney from Acme expired on Dec 1, 2026.', clientId: 'c1' };
const ENDED = { code: 'BOND_ENDED', message: 'The continuous bond on file for Acme ended on Dec 2, 2026.', clientId: 'c1' };
const stopped = { error: 'Not sent. Check these warnings first.', code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings: [EXPIRED, ENDED] };
const sameBill = { error: 'Not sent. Another ISF.', code: 'SAME_BILL_LIVE', total: 1, matches: [{ id: 'f9', status: 'accepted', createdAt: '2026-12-01T10:00:00Z', bill: 'MAEU1' }] };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetched = vi.fn();
const bodies = () => fetched.mock.calls.map(([, init]) => (init?.body ? JSON.parse(init.body) : null));
beforeEach(() => { fetched.mockReset(); vi.stubGlobal('fetch', fetched); render(<><SameBillDialog /><SendWarningsDialog /></>); });

const go = () => screen.getByRole('button', { name: 'Send anyway' }) as HTMLButtonElement;
const sendAnyway = async () => { fireEvent.click(await screen.findByRole('checkbox')); fireEvent.click(go()); };

describe("what the client's file says against an ISF", () => {
  it('is all shown, and the ISF goes once somebody ticks the box', async () => {
    fetched.mockResolvedValueOnce(answer(409, stopped)).mockResolvedValueOnce(answer(200, { filing: { id: 'f1' } }));
    const sent = filingsApi.submit('f1', { version: 3, editor: 'e' });
    expect(await screen.findByText(EXPIRED.message)).toBeTruthy();
    expect(screen.getByText(ENDED.message)).toBeTruthy();
    const link = screen.getByRole('link', { name: "Open the client's file" });
    expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual(['/clients/c1', '_blank']);
    expect(go().disabled).toBe(true);
    await sendAnyway();
    await expect(sent).resolves.toMatchObject({ filing: { id: 'f1' } });
    expect(bodies()).toEqual([{ version: 3, editor: 'e' }, { version: 3, editor: 'e', acknowledgeWarnings: ['POWER_EXPIRED', 'BOND_ENDED'] }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('stops it when somebody goes back', async () => {
    fetched.mockResolvedValueOnce(answer(409, stopped));
    const sent = filingsApi.submit('f1').catch((e) => e);
    fireEvent.click(await screen.findByRole('button', { name: 'Go back' }));
    expect((await sent).body.error).toContain('Not sent.');
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('is asked again when something else came up meanwhile', async () => {
    fetched.mockResolvedValueOnce(answer(409, { ...stopped, warnings: [EXPIRED] })).mockResolvedValueOnce(answer(409, stopped)).mockResolvedValueOnce(answer(200, {}));
    const sent = filingsApi.submit('f1');
    await sendAnyway();
    await screen.findByText(ENDED.message);
    expect(go().disabled).toBe(true);
    await sendAnyway();
    await sent;
    expect(bodies().map((b) => b?.acknowledgeWarnings)).toEqual([undefined, ['POWER_EXPIRED'], ['POWER_EXPIRED', 'BOND_ENDED']]);
  });

  it('comes before the question about the bill, and both answers go along', async () => {
    fetched.mockResolvedValueOnce(answer(409, stopped)).mockResolvedValueOnce(answer(409, sameBill)).mockResolvedValueOnce(answer(200, {}));
    const sent = filingsApi.amend('f1', { vesselName: 'NEW' });
    await sendAnyway();
    fireEvent.change(await screen.findByLabelText('Why a second one is needed'), { target: { value: 'Second part' } });
    fireEvent.click(go());
    await sent;
    expect(bodies()[2]).toEqual({ vesselName: 'NEW', acknowledgeWarnings: ['POWER_EXPIRED', 'BOND_ENDED'], duplicateReason: 'Second part' });
  });

  it('is asked for each one of a bulk send, by its bill, and an answer does not carry over', async () => {
    const no = (filingId: string, bol: string) => ({ filingId, bol, success: false, error: 'Not sent.', warnings: [EXPIRED] });
    fetched.mockResolvedValueOnce(answer(200, { submitted: 0, failed: 2, skipped: 0, skippedIds: [], results: [no('f1', 'ONE'), no('f2', 'TWO')] })).mockResolvedValueOnce(answer(200, {}));
    const sent = bulkApi.submit([{ id: 'f1', version: 1 }, { id: 'f2', version: 7 }]);
    await screen.findByText('Bill ONE');
    await sendAnyway();
    await screen.findByText('Bill TWO');
    expect(go().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect((await sent)).toMatchObject({ submitted: 1, failed: 1, results: [{ success: true }, { success: false, error: 'Not sent.' }] });
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(bodies()[1]).toMatchObject({ version: 1, acknowledgeWarnings: ['POWER_EXPIRED'] });
  });
});
