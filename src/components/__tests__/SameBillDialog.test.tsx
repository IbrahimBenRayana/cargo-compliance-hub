import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { abiDocumentsApi, filingsApi } from '@/api/client';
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
    expect(await screen.findByText('Another ISF for this bill is already with CBP')).toBeTruthy();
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
    const sends = [() => abiDocumentsApi.send('e1', true), () => abiDocumentsApi.cbpAction('e1', 'REPLACE', true), () => filingsApi.amend('f1', { vesselName: 'NEW' })];
    for (const send of sends) {
      fetched.mockResolvedValueOnce(answer(409, live)).mockResolvedValueOnce(answer(200, {}));
      const sent = send();
      fireEvent.change(await screen.findByLabelText('Why a second one is needed'), { target: { value: 'Second part' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
      await sent;
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(bodies().filter((_, i) => i % 2 === 1)).toEqual([
      { acknowledgeWarnings: true, duplicateReason: 'Second part' },
      { action: 'REPLACE', acknowledgeWarnings: true, duplicateReason: 'Second part' },
      { vesselName: 'NEW', duplicateReason: 'Second part' },
    ]);
  });
});
