import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { historyApi } from '@/api/client';
import type { HistoryFilter, HistoryKind } from '@/types/history';

/** `rev`: anything that is different once the filing changed, so that the change is read too. */
export function useFilingHistory(kind: HistoryKind, id: string, page: number, rev: unknown, enabled: boolean) {
  return useQuery({ queryKey: ['history', kind, id, page, rev], queryFn: () => historyApi.filing(kind, id, page), enabled, staleTime: 0, placeholderData: keepPreviousData });
}

export function useCompanyHistory(filter: HistoryFilter, before: number | undefined) {
  return useQuery({ queryKey: ['history', 'company', filter, before], queryFn: () => historyApi.company({ ...filter, before }), staleTime: 0, placeholderData: keepPreviousData });
}
export function useHistoryPeople(enabled: boolean) {
  return useQuery({ queryKey: ['history', 'people'], queryFn: async () => (await historyApi.people()).data, enabled });
}
