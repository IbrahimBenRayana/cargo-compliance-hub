import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clientsApi } from '@/api/client';
import { shownAs } from '@/lib/openRecord';
import type { Client, ClientInput, ClientSearch } from '@/types/client';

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
    mutationFn: async (input: T) => (await change(input)).client,
    onSuccess: (client) => {
      queryClient.setQueryData(['clients', client.id], client);
      queryClient.invalidateQueries({ queryKey: ['clients', 'list'] });
    },
  });
}

export const useSaveClient = () => useClientChange(({ saved, newId, input }: { saved?: Client; newId: string; input: ClientInput }) =>
  (saved ? clientsApi.update(saved.id, shownAs(saved), input) : clientsApi.create(newId, shownAs({ version: 1 }), input)));
export const useArchiveClient = () => useClientChange(({ id, archive }: { id: string; archive: boolean }) =>
  (archive ? clientsApi.archive(id) : clientsApi.restore(id)));
