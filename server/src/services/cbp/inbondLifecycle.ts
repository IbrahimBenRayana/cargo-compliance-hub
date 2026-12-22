/**
 * Native in-bond lifecycle (docs/specs/native-inbond.md).
 *
 * Local state follows what CBP holds, never what the user last clicked:
 *   cbpState      NOT_ON_FILE | ON_FILE | DELETED   what CBP has
 *   pendingAction ADD | DELETE | EVENT | null       the transaction in flight
 *   status        DRAFT | READY | TRANSMITTED | AUTHORIZED | ARRIVED |
 *                 EXPORTED | REJECTED | CANCELLED
 * CBP has no amend for in-bonds: "the in-bond must be deleted and re-added
 * providing the corrected information using the same in-bond number"
 * (In-Bond Process Document v2.1, p.11). So a correction is a delete, a
 * reopen, and a new add under the same number. One action at a time.
 * Events by entry type (CATAIR In-Bond, WP10 Note 1, INB-56): 61 IT only
 * arrives, 62 T&E arrives then exports, 63 IE only exports.
 */
export type InbondAction = 'ADD' | 'DELETE' | 'EVENT';
export type InbondCbpState = 'NOT_ON_FILE' | 'ON_FILE' | 'DELETED';

export interface InbondLifecycleState {
  status: string;
  cbpState: string;
  pendingAction: string | null;
}

type Check = { ok: true } | { ok: false; reason: string };

/** Statuses in which the payload may still change (and the filing may be deleted locally). */
export const INBOND_EDITABLE_STATUSES: ReadonlySet<string> = new Set(['DRAFT', 'READY', 'REJECTED']);

const ARRIVALS = new Set(['1', '2', '3']);
const EXPORTS = new Set(['5', '6', '7']);

function nothingPending(s: InbondLifecycleState): Check {
  return s.pendingAction
    ? { ok: false, reason: `A ${s.pendingAction.toLowerCase()} is already waiting for CBP's response.` }
    : { ok: true };
}

export function canStartInbondAdd(s: InbondLifecycleState): Check {
  const idle = nothingPending(s);
  if (!idle.ok) return idle;
  if (s.cbpState === 'ON_FILE') return { ok: false, reason: 'CBP already has this in-bond on file.' };
  if (s.status !== 'READY') return { ok: false, reason: 'Build the in-bond before sending it to CBP.' };
  return { ok: true };
}

export function canStartInbondDelete(s: InbondLifecycleState): Check {
  const idle = nothingPending(s);
  if (!idle.ok) return idle;
  if (s.cbpState !== 'ON_FILE' || s.status !== 'AUTHORIZED') {
    return { ok: false, reason: 'Only an authorized in-bond that has not yet arrived or been exported can be cancelled at CBP.' };
  }
  return { ok: true };
}

export function canStartInbondEvent(s: InbondLifecycleState, action: string, entryType: string): Check {
  const idle = nothingPending(s);
  if (!idle.ok) return idle;
  if (s.cbpState !== 'ON_FILE') return { ok: false, reason: 'CBP does not hold this in-bond, so no event can be reported on it.' };
  if (ARRIVALS.has(action)) {
    if (entryType === '63') return { ok: false, reason: 'An immediate exportation (63) is exported, not arrived.' };
    if (s.status !== 'AUTHORIZED') return { ok: false, reason: 'Only an in-bond still in transit can be arrived.' };
    return { ok: true };
  }
  if (EXPORTS.has(action)) {
    if (entryType === '61') return { ok: false, reason: 'An immediate transportation (61) is arrived, not exported.' };
    if (entryType === '62' && s.status !== 'ARRIVED') return { ok: false, reason: 'A transportation and exportation (62) must be arrived before it is exported.' };
    if (entryType === '63' && s.status !== 'AUTHORIZED') return { ok: false, reason: 'This in-bond is no longer in transit.' };
    return { ok: true };
  }
  if (action === 'A' || action === 'Z') {
    if (s.status !== 'AUTHORIZED') return { ok: false, reason: 'Only an in-bond still in transit can be transferred or diverted.' };
    return { ok: true };
  }
  return { ok: false, reason: `Unknown in-bond event ${action}.` };
}

export function canReopenInbond(s: InbondLifecycleState): Check {
  const idle = nothingPending(s);
  if (!idle.ok) return idle;
  if (s.status !== 'CANCELLED' && s.status !== 'REJECTED') {
    return { ok: false, reason: 'Only a cancelled or rejected in-bond can be reopened.' };
  }
  return { ok: true };
}

export function inbondStateOnStart(s: InbondLifecycleState, action: InbondAction): InbondLifecycleState {
  return { status: action === 'ADD' ? 'TRANSMITTED' : s.status, cbpState: s.cbpState, pendingAction: action };
}

export function inbondStateOnVerdict(
  s: InbondLifecycleState,
  verdict: 'ACCEPTED' | 'REJECTED',
  eventAction?: string,
): InbondLifecycleState {
  const accepted = verdict === 'ACCEPTED';
  switch (s.pendingAction) {
    case 'ADD':
      return accepted
        ? { status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null }
        : { status: 'REJECTED', cbpState: s.cbpState, pendingAction: null };
    case 'DELETE':
      return accepted
        ? { status: 'CANCELLED', cbpState: 'DELETED', pendingAction: null }
        : { status: s.status, cbpState: s.cbpState, pendingAction: null };
    case 'EVENT': {
      let status = s.status;
      if (accepted && eventAction && ARRIVALS.has(eventAction)) status = 'ARRIVED';
      if (accepted && eventAction && EXPORTS.has(eventAction)) status = 'EXPORTED';
      return { status, cbpState: s.cbpState, pendingAction: null };
    }
    default:
      return s; // nothing in flight: a duplicate or late response changes nothing
  }
}

/** The action provably never reached CBP (transmission FAILED): undo the start. */
export function inbondStateOnSendFailed(s: InbondLifecycleState): InbondLifecycleState {
  if (s.pendingAction === 'ADD') return { status: 'READY', cbpState: s.cbpState, pendingAction: null };
  if (s.pendingAction) return { status: s.status, cbpState: s.cbpState, pendingAction: null };
  return s;
}
