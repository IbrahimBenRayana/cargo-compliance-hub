import { useMutation, useQuery } from '@tanstack/react-query';
import { extractionsApi } from '@/api/client';
import type { ExtractionDecision, ExtractionFilingType } from '@/types/extraction';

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

export function useDecideExtraction() {
  return useMutation({
    mutationFn: ({ id, decisions, filingId }: { id: string; decisions: ExtractionDecision[]; filingId?: string }) =>
      extractionsApi.decide(id, decisions, filingId),
  });
}

export function useDiscardExtraction() {
  return useMutation({ mutationFn: (id: string) => extractionsApi.discard(id) });
}
