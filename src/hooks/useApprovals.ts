import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { approvalsApi } from '@/api/client';
import { useAuthStore } from '@/hooks/useAuth';
import { needsApproval } from '@/lib/approvalCodes';
import { shownAs } from '@/lib/openRecord';
import type { ApprovalAction, ApprovalKind, ApprovalPast, ApproversChange, SendAs } from '@/types/approval';

const useOn = () => useAuthStore((s) => !!s.user?.features?.approvals);

export function useApprovalTeam() {
  return useQuery({ queryKey: ['approvals', 'team'], queryFn: () => approvalsApi.team(), enabled: useOn() });
}
export function useApprovalQueue() {
  return useQuery({ queryKey: ['approvals', 'queue'], queryFn: () => approvalsApi.queue(), enabled: useOn(), staleTime: 0 });
}
export function useApprovalHistory(recordId: string | undefined) {
  const on = useOn();
  return useQuery({ queryKey: ['approvals', 'history', recordId], queryFn: async () => (await approvalsApi.history(recordId!)).data, enabled: on && !!recordId, staleTime: 0 });
}

/** What needs approval, and who can give it. */
export function useChangeApprovers() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (change: ApproversChange) => approvalsApi.change(change),
    onSuccess: (team) => { queryClient.setQueryData(['approvals', 'team'], team); },
    onError: (err: Error) => { toast.error(err.message || 'Nothing was changed. Try again in a moment.'); },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['approvals'] }); },
  });
}

/** Read again also after a failure: usually somebody else was first. */
export function useDecide() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: ({ id, what, note, version }: { id: string; what: Parameters<typeof approvalsApi.decide>[1]; note?: string; /** Of the record on the page. */ version?: number }) => approvalsApi.decide(id, what, note, shownAs({ version })),
    onError: (err: Error) => {
      toast.error(err.message || 'Nothing was changed. Try again in a moment.');
      // Usually the filing itself changed too: the page must not keep showing the old one next to a new request.
      void queryClient.invalidateQueries();
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['approvals'] }); },
  });
}

/** The last word on each action, without what was withdrawn or replaced. */
export function lastWords(rows: ApprovalPast[]): ApprovalPast[] {
  const seen = new Set<string>();
  return rows.filter((r) => r.status !== 'CANCELLED' && !seen.has(r.entityId + r.action) && seen.add(r.entityId + r.action));
}

/** Equal as data: a stored copy has its keys in another order. */
const inOrder = (_key: string, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(a, inOrder) === JSON.stringify(b, inOrder);

/**
 * How this person can send this filing. `send`: as always. `approve`: they are
 * an approver and somebody asked. `ask`: only ask for approval. `waiting`: they
 * asked already. The server decides; until it is known here, `send` is tried.
 * Without a record it is about several at once. `edits`: a correction that is
 * not on the record yet, so an approval of other edits is not one of these. `entryId`: a
 * document can be a paper of several entries, each asked for by itself.
 */
export function useSendApproval(kind: ApprovalKind, recordId: string | undefined, action: ApprovalAction, edits?: Record<string, unknown>, entryId?: string) {
  const queryClient = useQueryClient();
  const { data: team, isLoading: teamLoading } = useApprovalTeam();
  const history = useApprovalHistory(recordId);
  const [emergency, setEmergency] = useState(false);
  const [reason, setReason] = useState('');
  /** Which approval turned out not to be enough, and why. */
  const [refused, setRefused] = useState<{ action: string; approval?: string; message: string } | null>(null);

  const needed = !!team && team.scope !== 'OFF' && !(team.scope === 'ENTRIES' && (kind === 'filing' || kind === 'air_house_waybill'));
  const last = lastWords(history.data ?? []).find((r) => r.entityId === recordId && r.action === action);
  const live = last && !last.problem && (last.status === 'REQUESTED' || last.status === 'APPROVED') && (!edits || same(edits, last.proposed?.edits)) && (!entryId || last.proposed?.document?.entryId === entryId) ? last : undefined;
  const why = refused?.action === action && refused.approval === live?.id ? refused.message : null;
  const state = !needed ? 'send'
    : team.me.mayApprove ? (live?.status === 'REQUESTED' ? 'approve' : 'send')
    : live && !why ? (live.status === 'APPROVED' ? 'send' : 'waiting')
    : 'ask';
  const mayEmergency = !!team?.emergencySend && action !== 'CANCEL' && (state === 'ask' || state === 'waiting');
  const asEmergency = mayEmergency && (emergency || state === 'waiting');
  const asking = state === 'ask' && !asEmergency;
  const sendAs: SendAs = asking ? { askApproval: true } : asEmergency ? { emergencyReason: reason.trim() } : {};

  return {
    needed, state, live, why, team, mayEmergency, asEmergency, asking, sendAs, reason, setReason, setEmergency,
    /** Asked for or approved, and still good: the approval on the page has the buttons. */
    settled: needed && !!live,
    /** For the button that does it. */
    label: (otherwise: string) => (asking ? 'Ask for approval' : asEmergency ? 'Send without approval' : state === 'approve' ? 'Approve and send' : otherwise),
    loading: teamLoading || history.isLoading,
    ready: !asEmergency || reason.trim().length >= 5,
    /** Each time the question is opened. */
    start: (asEmergencySend = false) => { setEmergency(asEmergencySend); setReason(''); },
    /** `done`: asked for. `again`: the question stays open and now asks for approval. Null: about something else. */
    answered: (err: unknown): 'done' | 'again' | null => {
      const body = (err as { body?: { code?: string; error?: string } } | null)?.body;
      const code = body?.code ?? '';
      const known = code === 'APPROVAL_REQUESTED' || code === 'ALREADY_APPROVED' || needsApproval(code);
      if (!known) return null;
      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
      if (code === 'APPROVAL_REQUESTED') toast.success('Approval asked for. Nothing was sent to CBP yet.');
      else if (code === 'ALREADY_APPROVED') toast.info('This is approved already. You can send it now.');
      else {
        // Turned on since this page was loaded, or the team could not be read: the question changes once that is known.
        if (!needed) { toast.error(body?.error ?? 'This needs approval. Nothing was sent.'); void queryClient.invalidateQueries({ queryKey: ['currentUser'] }); }
        setRefused({ action, approval: live?.id, message: body?.error ?? 'This needs approval. Nothing was sent.' });
        return 'again';
      }
      return 'done';
    },
  };
}
export type SendApproval = ReturnType<typeof useSendApproval>;
