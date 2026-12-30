import type { SendAs } from '@/types/approval';
import { besideThePayload } from '@/lib/entryDraft';
import { optimisticSave } from '@/lib/optimisticSave';
import { saveRecord, shownAs } from '@/lib/openRecord';
import { useEffect, useRef } from 'react';
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  abiDocumentsApi,
  ABIDocumentDraft,
  AbiDocumentEnvelope,
  AbiDocumentListParams,
  HtsUnitsByNumber,
} from '../api/client';

export function useAbiDocumentsList(params?: AbiDocumentListParams, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['abi-documents', 'list', params],
    queryFn: () => abiDocumentsApi.list(params),
    enabled: options?.enabled ?? true,
  });
}

/** One page of the Entries list; the last page stays on screen while the next loads. */
export function useAbiDocumentsPage(params: AbiDocumentListParams) {
  return useQuery({
    queryKey: ['abi-documents', 'list', params],
    queryFn: () => abiDocumentsApi.list(params),
    placeholderData: keepPreviousData,
  });
}

export function useAbiDocumentFacets(params: Parameters<typeof abiDocumentsApi.facets>[0]) {
  return useQuery({
    queryKey: ['abi-documents', 'list', 'facets', params],
    queryFn: () => abiDocumentsApi.facets(params),
    placeholderData: keepPreviousData,
  });
}

/** How often to look for CBP's answer: until the summary's verdict, then slower while the release has none. */
export function entryAnswerPoll(entry?: { status: string; pendingAction?: string | null; releaseRequested?: boolean; cargoReleaseStatus?: string | null; cargoRelease?: { pendingAction: string | null } | null }): number | false {
  if (entry?.pendingAction || entry?.cargoRelease?.pendingAction) return 10_000;
  return entry?.status === 'ACCEPTED' && entry.releaseRequested && !entry.cargoReleaseStatus ? 30_000 : false;
}

export function useAbiDocument(id: string | undefined) {
  return useQuery({
    queryKey: ['abi-documents', id],
    queryFn: () => abiDocumentsApi.get(id!),
    enabled: !!id,
    refetchInterval: (query) => {
      const doc = query.state.data?.data;
      return doc?.status === 'SENDING' ? 3000 : entryAnswerPoll(doc);
    },
  });
}

export function useCreateAbiDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof abiDocumentsApi.create>[0]) =>
      abiDocumentsApi.create(body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['abi-documents', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

export function useUpdateAbiDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    // Offline, run (and fail) at once rather than pause: a paused save left
    // the wizard on "Saving..." forever with no "Not saved, retry".
    networkMode: 'always',
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: ABIDocumentDraft;
    }) => saveRecord(id, (opened) => abiDocumentsApi.update(id, { payload, ...opened }), (saved) => saved?.data?.version),
    ...optimisticSave<{ id: string; payload: ABIDocumentDraft }, AbiDocumentEnvelope, AbiDocumentEnvelope>(queryClient, {
      key: ({ id }) => ['abi-documents', id],
      edit: (old, { payload }) => ({ ...old, data: { ...old.data, ...besideThePayload({ payload: { ...old.data.payload, ...payload } }), updatedAt: new Date().toISOString() } }),
      saved: (old, saved) => ({ ...old, data: { ...old.data, ...saved?.data } }),
    }),
  });
}

export function useSendAbiDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    /** `version`: as this screen shows it. The server refuses to send one nobody here has seen. */
    mutationFn: (args: { id: string; version?: number; acknowledgeWarnings?: string[]; sendAs?: SendAs }) => abiDocumentsApi.send(args.id, args.acknowledgeWarnings, shownAs(args), args.sendAs),
    // Also after a refusal: it can be because somebody else changed the entry.
    onSettled: (_data, _err, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['abi-documents', id] });
      queryClient.invalidateQueries({ queryKey: ['abi-documents', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['approvals'] });
    },
  });
}

/** Sends the cargo release alone, before the summary. */
export function useSendRelease() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; version?: number; acknowledgeWarnings?: string[]; sendAs?: SendAs }) => abiDocumentsApi.sendRelease(args.id, args.acknowledgeWarnings, shownAs(args), args.sendAs),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['abi-documents'] });
      queryClient.invalidateQueries({ queryKey: ['approvals'] });
    },
  });
}

export function useDeleteAbiDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => abiDocumentsApi.remove(id),
    // Also after a failure: the entry may already be gone, deleted in another tab.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['abi-documents', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

/**
 * Transmit-time duty & fee estimate for a draft.
 *
 * Keyed UNDER the document key on purpose: the autosave mutation's
 * `invalidateQueries({ queryKey: ['abi-documents', id] })` prefix-matches
 * this key, so every saved edit automatically re-prices the estimate —
 * no manual wiring between the wizard steps and this hook.
 */
export function useDutyEstimate(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['abi-documents', id, 'estimate-duty'],
    queryFn: () => abiDocumentsApi.estimateDuty(id!),
    enabled: Boolean(id) && enabled,
    // The estimate must always reflect the latest save, never a 30s-old
    // snapshot (the app-wide default staleTime).
    staleTime: 0,
    select: (res) => res.data,
  });
}

/** The reporting units of every HTS number on a draft; numbers not looked up yet are absent. */
export function useHtsUnits(draft: ABIDocumentDraft, enabled = true): HtsUnitsByNumber {
  const numbers = [...new Set(
    (draft.manifest ?? []).flatMap((m) => (m?.invoices ?? []).flatMap((inv) => (inv?.items ?? []).map((it) => it?.htsNumber ?? ''))),
  )].filter((n) => /^\d{10}$/.test(n)).sort();
  const query = useQuery({
    queryKey: ['hts-units', numbers],
    queryFn: () => abiDocumentsApi.htsUnits(numbers),
    enabled: enabled && numbers.length > 0,
    placeholderData: keepPreviousData,
    // The tariff table changes with a USITC edition, not during a session.
    staleTime: Infinity,
    select: (res) => res.data,
  });
  return query.data ?? NO_UNITS;
}
const NO_UNITS: HtsUnitsByNumber = {};

export function usePollAbiDocument() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => abiDocumentsApi.poll(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: ['abi-documents', id] });
    },
  });
}

/**
 * Debounced autosave helper for the wizard.
 *
 * Usage:
 *   const autosave = useAbiDocumentAutosave(id);
 *   autosave.save({ header: { entryNumber: 'ABC123' } });
 *
 * Rapid calls to `save` within the debounce window are coalesced into one
 * PATCH. A trailing flush on unmount ensures pending edits are not lost.
 */
export function useAbiDocumentAutosave(id: string | undefined, debounceMs = 800) {
  const update = useUpdateAbiDocument();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<ABIDocumentDraft>({});
  const idRef = useRef(id);

  useEffect(() => {
    idRef.current = id;
  }, [id]);

  // Saves run one at a time, in order, so an older patch can never land
  // after a newer one; callers can await the last one (audit FPR-01).
  const chainRef = useRef<Promise<void>>(Promise.resolve());

  /**
   * Save whatever is pending now. Resolves once it (and every save before
   * it) is on the server; rejects if it failed, in which case the patch is
   * kept and retried on the next save or flush.
   */
  const flush = (): Promise<void> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const nextId = idRef.current;
    const payload = pendingRef.current;
    if (nextId && Object.keys(payload).length > 0) {
      pendingRef.current = {};
      chainRef.current = chainRef.current
        .catch(() => undefined)
        .then(() => update.mutateAsync({ id: nextId, payload }))
        .then(() => undefined)
        .catch((err) => {
          // Keep the unsaved patch under anything typed since.
          pendingRef.current = { ...payload, ...pendingRef.current };
          throw err;
        });
    }
    return chainRef.current;
  };

  const save = (patch: ABIDocumentDraft) => {
    pendingRef.current = { ...pendingRef.current, ...patch };
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      // A failed background save surfaces through `error`; the patch stays
      // pending for the next attempt.
      flush().catch(() => undefined);
    }, debounceMs);
  };

  // Flush any pending patch on unmount so we do not drop the last edit.
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const nextId = idRef.current;
      const payload = pendingRef.current;
      if (nextId && Object.keys(payload).length > 0) {
        pendingRef.current = {};
        update.mutate({ id: nextId, payload });
      }
    };
    // update.mutate is stable across renders; id is tracked via idRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    save,
    flush,
    isSaving: update.isPending,
    error: update.error,
  };
}
