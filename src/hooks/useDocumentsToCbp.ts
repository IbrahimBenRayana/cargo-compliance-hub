import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { entryDocumentsApi } from '@/api/client';
import type { SendAs } from '@/types/approval';
import type { DocumentToCbp } from '@/types/documentsToCbp';

/** What went to CBP for this entry, and what can. Read again while CBP has not answered. */
export function useDocumentsToCbp(entryId: string, enabled: boolean, rev: unknown) {
  return useQuery({
    queryKey: ['documents', 'to-cbp', entryId, rev], queryFn: () => entryDocumentsApi.list(entryId), enabled, placeholderData: keepPreviousData,
    refetchInterval: ({ state }) => (state.data?.sent.some((s) => s.state === 'WAITING') ? 30_000 : false),
  });
}

/** `input` null: something is still missing in the form. Asked once typing stops; what comes back is about the form as it is, or nothing. */
export function useDocumentPreview(entryId: string, input: DocumentToCbp | null) {
  const wanted = JSON.stringify(input);
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    const later = setTimeout(() => setAsked(wanted), 300);
    return () => clearTimeout(later);
  }, [wanted]);
  const { data, error } = useQuery({
    // Not under 'documents': a send reads those again, and this one would then be told it was already sent.
    queryKey: ['document-preview', entryId, asked], queryFn: () => entryDocumentsApi.preview(entryId, JSON.parse(asked) as DocumentToCbp), enabled: asked !== 'null', retry: false, staleTime: 60_000, gcTime: 0,
  });
  return asked === wanted ? { data, error } : { data: undefined, error: null };
}

export function useSendToCbp(entryId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (input: DocumentToCbp & SendAs) => entryDocumentsApi.send(entryId, input),
    // Also after a refusal: then something else changed first.
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['documents'] }); void queryClient.invalidateQueries({ queryKey: ['approvals'] }); void queryClient.invalidateQueries({ queryKey: ['history'] }); },
  });
}
