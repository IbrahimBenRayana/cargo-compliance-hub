/**
 * Native entry lifecycle (native go-live 4.1; audit BNA-03, FNA-12, UFF-07).
 *
 * An entry has two CBP outcomes: the entry summary (AX) and, when the AE
 * asked CBP to certify it for cargo release, the release (SX). They are
 * tracked separately (entrySummaryStatus / cargoReleaseStatus) and the
 * entry's status is derived from both: ACCEPTED only when everything
 * requested is accepted, REJECTED when either is rejected. A rejected
 * summary is not on file and can be corrected and sent again under the
 * same entry number; a rejected replace
 * keeps the state from before it, though CBP may have deleted the summary (entryVerdicts).
 *
 * CBP can also reject, inactivate or cancel a summary it accepted (UC, see
 * entryVerdicts). A rejected one stays on file and waits for a replacement. The
 * other two are final: CBP takes nothing more for a cancelled one (AE error B31).
 */
export type EntryAction = 'ADD' | 'REPLACE' | 'DELETE';
type Verdict = 'ACCEPTED' | 'REJECTED';

/** CBP ended the entry: its release (SO 23) or its summary (UC 5 and 6). */
export const endedByCbp = (s: { entrySummaryStatus: string | null; cargoReleaseStatus: string | null }) =>
  s.cargoReleaseStatus === 'CANCELLED' || s.entrySummaryStatus === 'CANCELLED' || s.entrySummaryStatus === 'INACTIVATED';

export interface EntryLifecycleState {
  status: string;
  cbpState: string;
  pendingAction: string | null;
  entrySummaryStatus: string | null;
  cargoReleaseStatus: string | null;
  releaseRequested: boolean;
}

export function deriveEntryStatus(s: EntryLifecycleState): string {
  if (s.cbpState === 'DELETED') return 'CANCELLED';
  // CBP cancelled the entry itself (SO code 23, e.g. no bill match).
  if (s.cargoReleaseStatus === 'CANCELLED') return 'CANCELLED';
  // What CBP did to the summary it holds, unless a change to it is waiting for an answer.
  if (endedByCbp(s) && !s.pendingAction) return 'CANCELLED';
  if (s.entrySummaryStatus === 'REJECTED' && (s.cbpState === 'NOT_ON_FILE' || !s.pendingAction)) return 'REJECTED';
  if (s.releaseRequested && s.cargoReleaseStatus === 'REJECTED') return 'REJECTED';
  if (s.entrySummaryStatus === 'ACCEPTED' && (!s.releaseRequested || s.cargoReleaseStatus === 'ACCEPTED')) {
    return s.pendingAction ? 'SENT' : 'ACCEPTED';
  }
  return s.pendingAction || s.entrySummaryStatus ? 'SENT' : s.status;
}

export function canStartEntryAction(s: EntryLifecycleState, action: EntryAction): { ok: true } | { ok: false; reason: string } {
  if (s.pendingAction) return { ok: false, reason: `A ${s.pendingAction.toLowerCase()} is already waiting for CBP's response.` };
  if (endedByCbp(s)) return { ok: false, reason: 'CBP cancelled this entry. File a new entry instead.' };
  if (action === 'ADD') {
    if (s.cbpState === 'ON_FILE') return { ok: false, reason: 'CBP already has this entry summary on file; replace it instead.' };
    if (s.cbpState === 'DELETED') return { ok: false, reason: 'This entry summary was deleted at CBP.' };
    if (s.status !== 'DRAFT' && s.status !== 'REJECTED') return { ok: false, reason: `An entry in status ${s.status} cannot be sent.` };
    return { ok: true };
  }
  if (s.cbpState !== 'ON_FILE') {
    return { ok: false, reason: `Only an entry summary that CBP holds can be ${action === 'REPLACE' ? 'replaced' : 'deleted'}.` };
  }
  return { ok: true };
}

export function entryStateOnStart(s: EntryLifecycleState, action: EntryAction): EntryLifecycleState {
  const next: EntryLifecycleState = { ...s, pendingAction: action };
  if (action === 'ADD') {
    next.entrySummaryStatus = null;
    next.cargoReleaseStatus = null;
  }
  return { ...next, status: 'SENT' };
}

export function entryStateOnSummaryVerdict(s: EntryLifecycleState, verdict: Verdict): EntryLifecycleState {
  let next: EntryLifecycleState;
  switch (s.pendingAction) {
    case 'ADD':
      next = verdict === 'ACCEPTED'
        ? { ...s, cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', pendingAction: null }
        : { ...s, cbpState: 'NOT_ON_FILE', entrySummaryStatus: 'REJECTED', pendingAction: null };
      break;
    case 'REPLACE':
      // Rejected, CBP may have deleted the accepted one (entryVerdicts). ON_FILE keeps the
      // next send a REPLACE, which CBP takes as add or replace.
      next = { ...s, cbpState: 'ON_FILE', entrySummaryStatus: verdict === 'ACCEPTED' ? 'ACCEPTED' : s.entrySummaryStatus ?? 'ACCEPTED', pendingAction: null };
      break;
    case 'DELETE':
      next = verdict === 'ACCEPTED'
        ? { ...s, cbpState: 'DELETED', pendingAction: null }
        : { ...s, cbpState: 'ON_FILE', pendingAction: null };
      break;
    default:
      return s;
  }
  return { ...next, status: deriveEntryStatus(next) };
}

export function entryStateOnReleaseVerdict(s: EntryLifecycleState, verdict: Verdict): EntryLifecycleState {
  const next = { ...s, cargoReleaseStatus: verdict };
  return { ...next, status: deriveEntryStatus(next) };
}

/** The action provably never reached CBP: back to the state before it started. */
export function entryStateOnSendFailed(_started: EntryLifecycleState, before: EntryLifecycleState): EntryLifecycleState {
  return { ...before, pendingAction: null };
}
