import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ isf: vi.fn(), entry: vi.fn(), inbond: vi.fn() }));
vi.mock('@/api/client', () => ({ filingsApi: { update: api.isf }, abiDocumentsApi: { update: api.entry }, inbondApi: { update: api.inbond } }));

import { useFilingAutosave, useUpdateFiling } from '@/hooks/useFilings';
import { useUpdateAbiDocument } from '@/hooks/useAbiDocument';
import { useUpdateInbond } from '@/hooks/useInbond';
import { openedRecord, saveRecord } from '../openRecord';

const client = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
beforeEach(() => { vi.clearAllMocks(); client.clear(); });

describe('saveRecord', () => {
  it('saves one at a time, each from the version the one before made', async () => {
    openedRecord({ id: 'a', version: 4 });
    const seen: Array<number | undefined> = [];
    let running = 0;
    const save = async (version?: number) => {
      expect(++running).toBe(1);
      seen.push(version);
      await new Promise((done) => setTimeout(done, 5));
      running--;
      return { version: version! + 1 };
    };
    await Promise.all([1, 2, 3].map(() => saveRecord('a', save, (s) => s.version)));
    expect(seen).toEqual([4, 5, 6]);
  });

  it('keeps the version it opened after a refused save, so trying again overwrites nothing', async () => {
    openedRecord({ id: 'b', version: 1 });
    const save = vi.fn().mockRejectedValueOnce(new Error('409')).mockResolvedValueOnce({ version: 2 });
    await expect(saveRecord('b', save, (s: { version: number }) => s.version)).rejects.toThrow('409');
    await saveRecord('b', save, (s: { version: number }) => s.version);
    expect(save.mock.calls).toEqual([[1], [1]]);
  });
});

describe('the screens', () => {
  it('an ISF, an entry and an in-bond say which version they opened', async () => {
    for (const id of ['f', 'e', 'i']) openedRecord({ id, version: 7 });
    api.isf.mockResolvedValue({ id: 'f', version: 8 });
    api.entry.mockResolvedValue({ data: { id: 'e', version: 8 } });
    api.inbond.mockResolvedValue({ filing: { id: 'i', version: 8 } });
    client.setQueryData(['filing', 'f'], { id: 'f', version: 7, vesselName: 'OLD' });
    client.setQueryData(['abi-documents', 'e'], { data: { id: 'e', version: 7, payload: {} } });
    client.setQueryData(['inbond', 'i'], { filing: { id: 'i', version: 7 } });
    const { result } = renderHook(() => ({ f: useUpdateFiling(), e: useUpdateAbiDocument(), i: useUpdateInbond() }), { wrapper });
    await act(async () => {
      await result.current.f.mutateAsync({ id: 'f', data: { vesselName: 'NEW' } });
      await result.current.e.mutateAsync({ id: 'e', payload: { entryType: '01' } });
      await result.current.i.mutateAsync({ id: 'i', payload: {} });
    });
    expect(api.isf).toHaveBeenCalledWith('f', { vesselName: 'NEW', version: 7 });
    expect(api.entry).toHaveBeenCalledWith('e', { payload: { entryType: '01' }, version: 7 });
    expect(api.inbond).toHaveBeenCalledWith('i', { payload: {}, version: 7 });
    // A form opened again right away starts from the saved version, not from the one before.
    expect(client.getQueryData(['filing', 'f'])).toMatchObject({ version: 8 });
    expect(client.getQueryData(['abi-documents', 'e'])).toMatchObject({ data: { version: 8 } });
    expect(client.getQueryData(['inbond', 'i'])).toMatchObject({ filing: { version: 8 } });
  });

  it('quick edits of one ISF never collide with each other', async () => {
    openedRecord({ id: 'q', version: 1 });
    api.isf.mockImplementation(async (_id: string, data: { version: number }) => { await new Promise((done) => setTimeout(done, 20)); return { id: 'q', version: data.version + 1 }; });
    const { result } = renderHook(() => useFilingAutosave('q', 0), { wrapper });
    act(() => { result.current.save({ vesselName: 'A' }); result.current.flush(); });
    act(() => { result.current.save({ vesselName: 'B' }); result.current.flush(); });
    await waitFor(() => expect(api.isf).toHaveBeenCalledTimes(2));
    expect(api.isf.mock.calls.map(([, data]) => data.version)).toEqual([1, 2]);
  });
});
