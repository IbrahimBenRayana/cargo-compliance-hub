import { optimisticSave } from '@/lib/optimisticSave';
import { saveRecord, shownAs } from '@/lib/openRecord';
import type { SendAs } from '@/types/approval';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  inbondApi,
  type InbondDetailResponse,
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
    mutationFn: (body: { entryType: InbondEntryType; payload?: InbondPayloadDraft; clientId?: string | null }) =>
      inbondApi.create(body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

export function useUpdateInbond() {
  const queryClient = useQueryClient();
  const show = optimisticSave<{ id: string; entryType?: InbondEntryType; payload?: InbondPayloadDraft; clientId?: string | null }, { filing: object }, { filing?: object }>(queryClient, {
    key: ({ id }) => ['inbond', id],
    edit: (old, { entryType, payload, clientId }) => ({ ...old, filing: { ...old.filing, ...(entryType && { entryType }), ...(payload && { payload }), ...(clientId !== undefined && { clientId }) } }),
    saved: (old, saved) => ({ ...old, filing: { ...old.filing, ...saved?.filing } }),
  });
  return useMutation({
    mutationFn: ({
      id,
      entryType,
      payload,
      clientId,
    }: {
      id: string;
      entryType?: InbondEntryType;
      payload?: InbondPayloadDraft;
      clientId?: string | null;
    }) => saveRecord(id, (opened) => inbondApi.update(id, { entryType, payload, clientId, ...opened }), (saved) => saved?.filing?.version),
    ...show,
    onSuccess: (saved, variables) => {
      show.onSuccess(saved, variables);
      queryClient.invalidateQueries({ queryKey: ['inbond', 'list'] });
    },
  });
}

export function useSetInbondClient(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (clientId: string | null) => saveRecord(id, (opened) => inbondApi.setClient(id, clientId, opened), (saved) => saved.filing.version),
    onSuccess: ({ filing: { clientId, version } }) => {
      queryClient.setQueryData<InbondDetailResponse>(['inbond', id], (old) => old && { ...old, filing: { ...old.filing, clientId, version } });
    },
    // Its answer may only have got lost.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['inbond', id] }),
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
    queryClient.invalidateQueries({ queryKey: ['approvals'] });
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
    mutationFn: ({ id, version, sendAs }: { id: string; version?: number; sendAs?: SendAs }) => inbondApi.transmit(id, shownAs({ version }), sendAs),
    onSettled: (_data, _err, { id }) => invalidate(id),
  });
}

/** Send a CBP delete for an authorized in-bond. */
export function useCancelInbondAtCbp() {
  const invalidate = useInvalidateFiling();
  return useMutation({
    mutationFn: ({ id, sendAs }: { id: string; sendAs?: SendAs }) => inbondApi.cancel(id, sendAs),
    onSettled: (_data, _err, { id }) => invalidate(id),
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
    mutationFn: ({ id, eventId, sendAs }: { id: string; eventId: string; sendAs?: SendAs }) =>
      inbondApi.transmitEvent(id, eventId, sendAs),
    onSettled: (_data, _err, { id }) => invalidate(id),
  });
}
