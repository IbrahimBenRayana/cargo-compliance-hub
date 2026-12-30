/** The FDA side of the entry being edited: whether it is on, what FDA takes, and what the draft still needs. */
import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { pgaApi, type ABIDocumentDraft } from '@/api/client';
import { useCurrentUser } from '@/hooks/useAuth';
import type { PgaDraftIssue } from '@/types/pga';
import { linesOf, stillStands } from './lineData';

/** Of the entry, only what the agency checks read. */
const partToCheck = (draft: ABIDocumentDraft) => ({
  entryType: draft.entryType, modeOfTransport: draft.modeOfTransport, dates: { arrivalDate: draft.dates?.arrivalDate },
  manifest: (draft.manifest ?? []).map((m) => ({
    carrier: { code: m?.carrier?.code, vesselName: m?.carrier?.vesselName }, ports: { portOfUnlading: m?.ports?.portOfUnlading },
    invoices: (m?.invoices ?? []).map((inv) => ({ items: (inv?.items ?? []).map((it) => ({ pga: it?.pga })) })),
  })),
});

export type CheckState = 'checking' | 'checked' | 'failed';
export interface Fda { on: boolean; state: CheckState; issues: PgaDraftIssue[]; retry: () => void; /** The tariff numbers we connect with FDA. */ hinted: string[] }

export function useFda(draft: ABIDocumentDraft): Fda {
  const on = useCurrentUser().data?.features?.fdaPga === true;
  const used = on && (draft.manifest ?? []).some((m) => m?.invoices?.some((inv) => inv?.items?.some((it) => it?.pga?.length)));
  const now = useMemo(() => (used ? JSON.stringify(partToCheck(draft)) : ''), [used, draft]);
  const [asked, setAsked] = useState(now);
  useEffect(() => {
    const wait = setTimeout(() => setAsked(now), 500);
    return () => clearTimeout(wait);
  }, [now]);
  const { data, isError, isPlaceholderData, refetch } = useQuery({
    queryKey: ['pga-check', asked],
    queryFn: async () => { const entry = JSON.parse(asked) as ABIDocumentDraft; return { issues: (await pgaApi.check(entry)).issues, of: linesOf(entry) }; },
    enabled: asked !== '',
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 60_000,
  });
  const state: CheckState = asked === now && isError ? 'failed' : asked !== now || !data || isPlaceholderData ? 'checking' : 'checked';
  const issues = useMemo(() => {
    if (!used || !data) return [];
    const lines = linesOf(draft);
    const declared = (of: typeof lines, i: PgaDraftIssue) => of[i.line!]?.item.pga?.[i.declaration!];
    return data.issues.filter((i) => i.line === null || stillStands(i.field, declared(data.of, i), declared(lines, i)));
  }, [used, data, draft]);
  // One question for the whole entry, however many lines it has.
  const numbers = useMemo(() => [...new Set(linesOf(draft).map((l) => l.item.htsNumber ?? ''))].filter((h) => /^\d{10}$/.test(h)).sort(), [draft]);
  const hints = useQuery({ queryKey: ['pga', 'fda-hints', numbers.join()], queryFn: () => pgaApi.fdaHints(numbers), enabled: on && numbers.length > 0, placeholderData: keepPreviousData, staleTime: Infinity });
  return { on, state, issues, retry: () => void refetch(), hinted: hints.data?.hinted ?? [] };
}

export function useFdaChoices(enabled: boolean) {
  return useQuery({ queryKey: ['pga', 'fda-choices'], queryFn: () => pgaApi.fdaChoices(), enabled, staleTime: Infinity, select: (r) => r.choices });
}
