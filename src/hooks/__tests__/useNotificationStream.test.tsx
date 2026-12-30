import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useNotificationStream } from '../useNotificationStream';

vi.mock('@/api/client', () => ({ getAccessToken: () => 'token' }));
afterEach(() => vi.unstubAllGlobals());

it('refreshes the open entry and the list when CBP sends a notice', () => {
  let hear: (ev: { data: string }) => void = () => {};
  vi.stubGlobal('EventSource', class { addEventListener(_: string, on: typeof hear) { hear = on; } removeEventListener() {} close() {} });
  const client = new QueryClient();
  const refresh = vi.spyOn(client, 'invalidateQueries');
  renderHook(() => useNotificationStream(), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  hear({ data: JSON.stringify({ kind: 'entry_cbp_notice' }) });
  expect(refresh.mock.calls.map(([q]) => q?.queryKey)).toEqual([['notifications'], ['abi-document'], ['abi-documents']]);
});
