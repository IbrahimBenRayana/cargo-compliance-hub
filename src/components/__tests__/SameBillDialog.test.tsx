import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { abiDocumentsApi, bulkApi, filingsApi } from '@/api/client';
import { SameBillDialog } from '../SameBillDialog';

const live = { error: 'Not sent. Another ISF for bill MAEU1 is already with CBP.', code: 'SAME_BILL_LIVE', total: 1, matches: [{ id: 'f9', status: 'accepted', createdAt: '2026-12-01T10:00:00Z', bill: 'MAEU1' }] };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetched = vi.fn();
const bodies = () => fetched.mock.calls.map(([, init]) => (init?.body ? JSON.parse(init.body) : null));
beforeEach(() => { fetched.mockReset(); vi.stubGlobal('fetch', fetched); });

describe('a second send for a bill', () => {
  it('asks why, and sends again with the reason', async () => {
    fetched.mockResolvedValueOnce(answer(409, live)).mockResolvedValueOnce(answer(200, { filing: { id: 'f1' } }));
    render(<SameBillDialog />);
    const sent = filingsApi.submit('f1');
    expect(await screen.findByText('Another ISF for this bill was already sent')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/shipments/f9');
    const go = screen.getByRole('button', { name: 'Send anyway' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why a second one is needed'), { target: { value: '  ok ' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why a second one is needed'), { target: { value: ' Split shipment ' } });
    fireEvent.click(go);
    await expect(sent).resolves.toMatchObject({ filing: { id: 'f1' } });
    expect(bodies()).toEqual([null, { duplicateReason: 'Split shipment' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks what was found when an earlier send of the same one got no clear answer', async () => {
    fetched.mockResolvedValueOnce(answer(409, { error: 'Not sent.', code: 'EARLIER_SEND_UNKNOWN', total: 0, matches: [] })).mockResolvedValueOnce(answer(200, { filing: { id: 'f1' } }));
    render(<SameBillDialog />);
    const sent = filingsApi.submit('f1');
    expect(await screen.findByText('CBP may already have this ISF')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    fireEvent.change(screen.getByLabelText('What you found'), { target: { value: 'Not in ACE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    await sent;
    expect(bodies()).toEqual([null, { duplicateReason: 'Not in ACE' }]);
  });

  it('sends nothing more when the person decides not to', async () => {
    fetched.mockResolvedValueOnce(answer(409, live));
    render(<SameBillDialog />);
    const sent = filingsApi.submit('f1').catch((e) => e);
    fireEvent.click(await screen.findByRole('button', { name: 'Do not send' }));
    expect((await sent).body.error).toContain('Not sent.');
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('keeps what an entry or an amendment was sent with', async () => {
    render(<SameBillDialog />);
    const sends = [() => abiDocumentsApi.send('e1', ['CTPAT']), () => abiDocumentsApi.cbpAction('e1', 'REPLACE', ['CTPAT']), () => filingsApi.amend('f1', { vesselName: 'NEW' })];
    for (const send of sends) {
      fetched.mockResolvedValueOnce(answer(409, live)).mockResolvedValueOnce(answer(200, {}));
      const sent = send();
      fireEvent.change(await screen.findByLabelText('Why a second one is needed'), { target: { value: 'Second part' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
      await sent;
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(bodies().filter((_, i) => i % 2 === 1)).toEqual([
      { acknowledgeWarnings: ['CTPAT'], duplicateReason: 'Second part' },
      { action: 'REPLACE', acknowledgeWarnings: ['CTPAT'], duplicateReason: 'Second part' },
      { vesselName: 'NEW', duplicateReason: 'Second part' },
    ]);
  });

  const answerQuestion = async (bill: string, reason: string | null) => {
    await screen.findByText(`Bill ${bill}`);
    if (reason) fireEvent.change(screen.getByLabelText('Why a second one is needed'), { target: { value: reason } });
    fireEvent.click(screen.getByRole('button', { name: reason ? 'Send anyway' : 'Do not send' }));
  };
  const onBill = (bill: string) => ({ ...live, matches: [{ ...live.matches[0], bill }] });

  it('two sends at once are asked about one after the other, each with its own reason', async () => {
    fetched.mockImplementation(async (url: string, init?: { body?: string }) => (init?.body ? answer(200, { filing: { id: url } }) : answer(409, onBill(url.includes('f1') ? 'ONE' : 'TWO'))));
    render(<SameBillDialog />);
    const sent = Promise.all([filingsApi.submit('f1'), filingsApi.submit('f2')]);
    await answerQuestion('ONE', 'Reason one');
    await answerQuestion('TWO', 'Reason two');
    await sent;
    const withReason = fetched.mock.calls.filter(([, init]) => init?.body).map(([url, init]) => [String(url).includes('f1') ? 'f1' : 'f2', JSON.parse(init.body)]);
    expect(withReason).toEqual([['f1', { duplicateReason: 'Reason one' }], ['f2', { duplicateReason: 'Reason two' }]]);
  });

  it('a bulk send asks for each one that needs it', async () => {
    const stopped = (filingId: string, bill: string) => ({ filingId, bol: bill, success: false, error: 'Not sent.', sameBill: { total: 1, matches: onBill(bill).matches } });
    fetched.mockResolvedValueOnce(answer(200, { submitted: 1, failed: 2, skipped: 0, skippedIds: [], results: [{ filingId: 'f0', bol: 'X', success: true }, stopped('f1', 'ONE'), stopped('f2', 'TWO')] }))
      .mockResolvedValueOnce(answer(200, { filing: { id: 'f2' } }));
    render(<SameBillDialog />);
    const sent = bulkApi.submit([{ id: 'f0' }, { id: 'f1', version: 1 }, { id: 'f2', version: 7 }]);
    await answerQuestion('ONE', null);
    await answerQuestion('TWO', 'Second part');
    const result = await sent;
    expect(result).toMatchObject({ submitted: 2, failed: 1 });
    expect(result.results.map((r) => r.success)).toEqual([true, false, true]);
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetched.mock.calls[0][1].body)).toMatchObject({ filingIds: ['f0', 'f1', 'f2'], versions: { f1: 1, f2: 7 } });
    expect(fetched.mock.calls[1][0]).toContain('/f2/submit');
    expect(JSON.parse(fetched.mock.calls[1][1].body)).toMatchObject({ version: 7, duplicateReason: 'Second part' });
  });
});
