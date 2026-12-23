import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { extractionsApi } from '@/api/client';
import type { Extraction, ExtractionDecision, ExtractionFilingType } from '@/types/extraction';

/** How often the result is asked for while the documents are being read. */
const POLL_MS = 1500;

export function useStartExtraction() {
  return useMutation({
    mutationFn: ({ files, filingType, filingId }: { files: File[]; filingType: ExtractionFilingType; filingId?: string }) =>
      extractionsApi.start(files, filingType, filingId),
  });
}

/** The extraction, re-fetched until it is ready or has failed. */
export function useExtraction(id: string | undefined) {
  return useQuery({
    queryKey: ['extraction', id],
    queryFn: () => extractionsApi.get(id!),
    enabled: !!id,
    refetchInterval: (query) => (query.state.data?.status === 'queued' || query.state.data?.status === 'reading' || !query.state.data ? POLL_MS : false),
    staleTime: Infinity,
  });
}

/** Reviews that can be opened again: the filing's when one is given, otherwise the user's own unapplied ones. */
export function useOpenExtractions(filingId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['extractions', filingId ?? 'mine'],
    queryFn: () => extractionsApi.list(filingId),
    enabled,
    staleTime: 30_000,
  });
}

export function useDecideExtraction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decisions, filingId }: { id: string; decisions: ExtractionDecision[]; filingId?: string }) =>
      extractionsApi.decide(id, decisions, filingId),
    onSuccess: (saved, { id }) => {
      // The stored copy now carries the decisions and, when a filing was named, belongs to it.
      queryClient.setQueryData<Extraction>(['extraction', id], (old) => (old ? { ...old, ...saved } : saved));
      queryClient.invalidateQueries({ queryKey: ['extractions'] });
    },
  });
}

export function useDiscardExtraction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => extractionsApi.discard(id),
    onSuccess: (_gone, id) => {
      queryClient.removeQueries({ queryKey: ['extraction', id] });
      queryClient.invalidateQueries({ queryKey: ['extractions'] });
    },
  });
}
