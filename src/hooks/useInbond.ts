import { saveRecord } from '@/lib/openRecord';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  inbondApi,
  type InbondEntryType,
  type InbondListParams,
  type InbondPayloadDraft,
  type InbondRecordEventBody,
} from '../api/client';

export function useInbondList(params?: InbondListParams) {
  return useQuery({
    queryKey: ['inbond', 'list', params],
    queryFn: () => inbondApi.list(params),
  });
}

/** How often to re-read a filing while CBP's answer is outstanding. */
export const INBOND_PENDING_POLL_MS = 10_000;

export function useInbondFiling(id: string | undefined) {
  return useQuery({
    queryKey: ['inbond', id],
    queryFn: () => inbondApi.get(id!),
    enabled: !!id,
    // Poll only while a CBP transaction is in flight; stop once it settles.
    refetchInterval: (query) =>
      query.state.data?.filing?.pendingAction ? INBOND_PENDING_POLL_MS : false,
  });
}

export function useCreateInbond() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { entryType: InbondEntryType; payload?: InbondPayloadDraft }) =>
      inbondApi.create(body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

export function useUpdateInbond() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      entryType,
      payload,
    }: {
      id: string;
      entryType?: InbondEntryType;
      payload?: InbondPayloadDraft;
    }) => saveRecord(id, (opened) => inbondApi.update(id, { entryType, payload, ...opened }), (saved) => saved?.filing?.version),
    // A form opened again before the answer is back must show this edit.
    onMutate: async ({ id, payload }) => {
      await queryClient.cancelQueries({ queryKey: ['inbond', id] });
      if (payload) queryClient.setQueryData(['inbond', id], (old: { filing: object } | undefined) => old && { ...old, filing: { ...old.filing, payload } });
    },
    onError: (_err, { id }) => { queryClient.invalidateQueries({ queryKey: ['inbond', id] }); },
    onSuccess: (saved, { id }) => {
      // Reopening the form must start from what was just saved.
      queryClient.setQueryData(['inbond', id], (old: { filing: object } | undefined) => old && { ...old, filing: { ...old.filing, ...saved?.filing } });
      queryClient.invalidateQueries({ queryKey: ['inbond', id] });
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

export function useDeleteInbond() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => inbondApi.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

/** Validate & build the wire; a 422 rejection carries err.body.issues. */
export function useBuildInbond() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => inbondApi.build(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: ['inbond', id] });
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

export function useRecordInbondEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: InbondRecordEventBody }) =>
      inbondApi.recordEvent(id, body),
    onSuccess: (_data, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['inbond', id] });
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

function useInvalidateFiling() {
  const queryClient = useQueryClient();
  return (id: string) => {
    queryClient.invalidateQueries({ queryKey: ['inbond', id] });
    queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
  };
}

/**
 * Send the in-bond add to CBP. Errors carry err.status and err.body
 * ({error, code, issues?}); the filing query is re-read either way so the
 * page shows what the server now holds.
 */
export function useTransmitInbond() {
  const invalidate = useInvalidateFiling();
  return useMutation({
    mutationFn: (id: string) => inbondApi.transmit(id),
    onSettled: (_data, _err, id) => invalidate(id),
  });
}

/** Send a CBP delete for an authorized in-bond. */
export function useCancelInbondAtCbp() {
  const invalidate = useInvalidateFiling();
  return useMutation({
    mutationFn: (id: string) => inbondApi.cancel(id),
    onSettled: (_data, _err, id) => invalidate(id),
  });
}

/** CANCELLED or REJECTED back to DRAFT, same in-bond number. */
export function useReopenInbond() {
  const invalidate = useInvalidateFiling();
  return useMutation({
    mutationFn: (id: string) => inbondApi.reopen(id),
    onSettled: (_data, _err, id) => invalidate(id),
  });
}

/** Send one recorded or rejected event to CBP. */
export function useTransmitInbondEvent() {
  const invalidate = useInvalidateFiling();
  return useMutation({
    mutationFn: ({ id, eventId }: { id: string; eventId: string }) =>
      inbondApi.transmitEvent(id, eventId),
    onSettled: (_data, _err, { id }) => invalidate(id),
  });
}
