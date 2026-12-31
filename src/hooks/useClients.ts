import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clientsApi, suppliersApi } from '@/api/client';
import { shownAs } from '@/lib/openRecord';
import type { Client, ClientFilings, ClientInput, FilingKind, PageOf, ClientSearch, PastPick, SupplierInput, SendStop } from '@/types/client';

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
      // All that is kept under it. How long a power of attorney lasts depends on the legal form, a bond loses
      // a number that is taken off, which filings are its own depends on its numbers, and its history grew.
      queryClient.invalidateQueries({ queryKey: ['clients', client.id], predicate: (q) => q.queryKey.length > 2 });
      queryClient.invalidateQueries({ queryKey: ['clients', 'list'] });
    },
  });
}

export const useSaveClient = () => useClientChange(({ saved, newId, input }: { saved?: Client; newId: string; input: ClientInput }) =>
  (saved ? clientsApi.update(saved.id, shownAs(saved), input) : clientsApi.create(newId, shownAs({ version: 1 }), input)));
export const useArchiveClient = () => useClientChange(({ id, archive }: { id: string; archive: boolean }) =>
  (archive ? clientsApi.archive(id) : clientsApi.restore(id)));

/** What is kept on a client: powers of attorney, importer checks, bonds, suppliers. */
export function useClientRecords<R>(clientId: string, api: { name: string; list: (clientId: string) => Promise<R[]> }) {
  return useQuery({ queryKey: ['clients', clientId, api.name], queryFn: () => api.list(clientId) });
}
/** Any change to them. `cacheKey`: where a record that is not on a client is read from. The list is read again also when it failed: its answer may only have got lost. Nobody waits for that. */
export function useRecordChange<T, R>(clientId: string, api: { name: string; cacheKey?: (ownerId: string) => string[] }, change: (input: T) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({ networkMode: 'always', mutationFn: change, onSettled: () => { void queryClient.invalidateQueries({ queryKey: api.cacheKey?.(clientId) ?? ['clients', clientId, api.name] }); } });
}

/** Under the suppliers in the cache, so it is read again whenever they change. */
export function useSeenSuppliers(clientId: string) {
  return useQuery({ queryKey: ['clients', clientId, 'suppliers', 'seen'], queryFn: () => suppliersApi.seen(clientId), refetchOnWindowFocus: false });
}
/** Asked for once the typing pauses. An answer is only given for the details now on the screen. */
export function useSuggestedMid(party: Omit<SupplierInput, 'mid' | 'postalCode'>) {
  const now = JSON.stringify(party);
  const [asked, setAsked] = useState(now);
  useEffect(() => { const wait = setTimeout(() => setAsked(now), 350); return () => clearTimeout(wait); }, [now]);
  const { data, isError, refetch } = useQuery({ queryKey: ['suggested-mid', asked], queryFn: () => suppliersApi.suggest(JSON.parse(asked)) });
  const current = asked === now;
  return { suggested: (current && data) || null, waiting: !current || (data === undefined && !isError), failed: current && isError, retry: () => { void refetch(); } };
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

export const useSendRules = () => useQuery({ queryKey: ['send-rules'], queryFn: () => clientsApi.sendRules(), refetchOnWindowFocus: false });
export function useSaveSendRules() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: (stops: SendStop[]) => clientsApi.setSendRules(stops), onSuccess: (rules) => queryClient.setQueryData(['send-rules'], rules) });
}

/** A page of what there is of a client. Read anew each time it opens: filings change without this page. */
function useClientPages<T extends PageOf<unknown>>(clientId: string, key: unknown[], read: () => Promise<T>) {
  return useQuery({ queryKey: ['clients', clientId, ...key], queryFn: read, staleTime: 0, placeholderData: (last, query) => (query?.queryKey[1] === clientId ? last : undefined) });
}
export const useClientFilings = (id: string, page: number, kind?: FilingKind) => useClientPages<ClientFilings>(id, ['filings', kind, page], () => clientsApi.filings(id, page, kind));
export const useClientDocuments = (id: string, page: number) => useClientPages(id, ['documents', page], () => clientsApi.documents(id, page));
export const useClientChanges = (id: string, page: number) => useClientPages(id, ['changes', page], () => clientsApi.changes(id, page));
