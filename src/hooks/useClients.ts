import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clientsApi } from '@/api/client';
import { shownAs } from '@/lib/openRecord';
import type { Client, ClientInput, ClientSearch, PastPick } from '@/types/client';

export function useClientSearch(input: ClientSearch) {
  return useQuery({ queryKey: ['clients', 'list', input], queryFn: () => clientsApi.search(input), placeholderData: keepPreviousData });
}

export function useClient(id: string | undefined) {
  return useQuery({ queryKey: ['clients', id], queryFn: async () => (await clientsApi.get(id!)).client, enabled: !!id });
}

/** Every change answers with the client as it now is. */
function useClientChange<T>(change: (input: T) => Promise<{ client: Client }>) {
  const queryClient = useQueryClient();
  return useMutation({
    // Offline it fails and says so, instead of waiting in silence.
    networkMode: 'always',
    mutationFn: async (input: T) => (await change(input)).client,
    onSuccess: (client) => {
      queryClient.setQueryData(['clients', client.id], client);
      // How long a power of attorney lasts depends on the legal form.
      queryClient.invalidateQueries({ queryKey: ['clients', client.id, 'powers'] });
      queryClient.invalidateQueries({ queryKey: ['clients', 'list'] });
    },
  });
}

export const useSaveClient = () => useClientChange(({ saved, newId, input }: { saved?: Client; newId: string; input: ClientInput }) =>
  (saved ? clientsApi.update(saved.id, shownAs(saved), input) : clientsApi.create(newId, shownAs({ version: 1 }), input)));
export const useArchiveClient = () => useClientChange(({ id, archive }: { id: string; archive: boolean }) =>
  (archive ? clientsApi.archive(id) : clientsApi.restore(id)));

export function usePowers(clientId: string) {
  return useQuery({ queryKey: ['clients', clientId, 'powers'], queryFn: async () => (await clientsApi.powers(clientId)).powers });
}
/** Any change to them. The list is read again also when it failed: its answer may only have got lost. Nobody waits for that. */
export function usePowerChange<T, R>(clientId: string, change: (input: T) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({ networkMode: 'always', mutationFn: change, onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['clients', clientId, 'powers'] }); } });
}

/** Read anew each time the page opens: it changes with every accepted filing. */
export function usePastImporters() {
  return useQuery({ queryKey: ['clients', 'from-filings'], queryFn: () => clientsApi.pastImporters(), staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false });
}
export function useAddPastImporters() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (picks: PastPick[]) => clientsApi.addPastImporters(picks),
    // Also when its answer got lost: some may be there now.
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['clients', 'list'] }), queryClient.invalidateQueries({ queryKey: ['clients', 'from-filings'] })]),
  });
}
