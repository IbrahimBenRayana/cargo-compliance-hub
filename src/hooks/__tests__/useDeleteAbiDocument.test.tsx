import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useDeleteAbiDocument } from '../useAbiDocument';

const { remove } = vi.hoisted(() => ({ remove: vi.fn() }));
vi.mock('../../api/client', () => ({ abiDocumentsApi: { remove } }));

describe('useDeleteAbiDocument', () => {
  it.each([
    ['the entry was deleted', () => remove.mockResolvedValueOnce(undefined)],
    ['the entry was already gone', () => remove.mockRejectedValueOnce(new Error('ABI document not found'))],
  ])('refreshes the entries list, its counts and the dashboard when %s', async (_name, answer) => {
    answer();
    const client = new QueryClient();
    const keys = [['abi-documents', 'list', {}], ['abi-documents', 'list', 'facets', {}], ['dashboard']];
    keys.forEach((k) => client.setQueryData(k, {}));
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useDeleteAbiDocument(), { wrapper });
    await act(async () => { await result.current.mutateAsync('e1').catch(() => {}); });
    keys.forEach((k) => expect(client.getQueryState(k)?.isInvalidated).toBe(true));
  });
});
