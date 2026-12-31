import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { documentsApi } from '@/api/client';
import type { HistoryKind } from '@/types/history';

/** `rev`: anything that is different once the filing changed: a send ends the removing. */
export function useDocuments(kind: HistoryKind, id: string, rev: unknown) {
  return useQuery({ queryKey: ['documents', kind, id, rev], queryFn: () => documentsApi.list(kind, id), placeholderData: keepPreviousData });
}

export function useDocumentChange<T>(change: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always', mutationFn: change,
    // Also after a refusal: then something else changed first. All of them, because an entry shows those of its ISF.
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['documents'] }); void queryClient.invalidateQueries({ queryKey: ['clients'], predicate: (q) => q.queryKey.length > 2 }); },
  });
}
