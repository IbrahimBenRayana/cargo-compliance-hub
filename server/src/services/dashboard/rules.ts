/**
 * What the dashboard says about a shipment: which stage it is in, and whether
 * it needs someone (spec: docs/specs/dashboard-redesign.md §5.3, §9.3).
 *
 * Pure functions over a few scalar fields, so every rule can be tested at its
 * boundaries. The first matching rule wins and a shipment yields one action.
 * Everything here describes stored state; nothing promises what CBP will do.
 */
import { isfFilingDeadline } from '../isfDeadline.js';
import { shownStatus, type ReleaseState } from '../cbp/releaseLifecycle.js';
import { endOfEasternDay, workingDaysLeft } from '../cbp/summaryDue.js';
import { isOverdue } from '../cbp/unanswered.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const FILING_STATUSES = ['draft', 'submitted', 'pending_cbp', 'accepted', 'rejected', 'on_hold', 'amended', 'cancelled'] as const;
export const ENTRY_STATUSES = ['DRAFT', 'SENDING', 'SENT', 'ACCEPTED', 'REJECTED', 'CANCELLED'] as const;

const ACCEPTED_LOOKBACK_DAYS = 30;
/** An entry filed in another system never appears here, so Ready for entry has to expire. */
const ENTRY_NEEDED_MAX_DAYS_PAST_ARRIVAL = 15;
const ENTRY_NEEDED_SOON_DAYS = 5;
const ENTRY_NEEDED_UNKNOWN_ARRIVAL_DAYS = 60;
/** Working days left to send the summary of a released entry. */
const SUMMARY_NOW_DAYS = 1;
const SUMMARY_SOON_DAYS = 5;

export type Lane = 'now' | 'soon' | 'later';
export type Stage = 'isf_to_send' | 'isf_sent' | 'entry_needed' | 'entry_to_send' | 'entry_sent' | 'accepted';
export type ActionKind =
  | 'isf_overdue' | 'isf_due' | 'isf_rejected' | 'isf_change_rejected'
  | 'isf_no_date' | 'isf_on_hold' | 'isf_draft'
  | 'entry_rejected' | 'entry_change_rejected' | 'entry_release_rejected'
  | 'entry_draft' | 'entry_needed'
  /** Of an entry whose cargo release went to CBP before its summary. */
  | 'release_rejected' | 'summary_late' | 'summary_due' | 'summary_to_send'
  | 'cbp_no_response' | 'cbp_outcome_unknown' | 'cbp_conditional' | 'tracking_hold';

export interface Due { at: Date; basis: 'LADING' | 'ETD_ESTIMATE' | 'SUMMARY' }
export interface Classification { kind: ActionKind; lane: Lane; due: Due | null }
export interface TransmissionFacts { status: string; sentAt: Date | null }

export interface FilingFacts {
  id: string;
  filingType: string;
  status: string;
  cbpState: string;
  pendingAction: string | null;
  lastTransmissionId: string | null;
  estimatedDeparture: Date | null;
  estimatedLading: Date | null;
  estimatedArrival: Date | null;
  acceptedAt: Date | null;
  rejectedAt: Date | null;
  amendedAt: Date | null;
  updatedAt: Date;
}

/** A cargo release sent before its summary (cbp/releaseLifecycle.ts), while the entry is on that path. */
export interface ReleaseFacts extends ReleaseState {
  lastTransmissionId: string | null;
  summaryDue: string | null;
  lastError: string | null;
  updatedAt: Date;
}

export interface EntryFacts {
  id: string;
  filingId: string | null;
  status: string;
  cbpState: string;
  /** CBP rejected a replacement and may have deleted the summary it held. */
  onFileUncertain?: boolean;
  pendingAction: string | null;
  lastTransmissionId: string | null;
  entrySummaryStatus: string | null;
  cargoReleaseStatus: string | null;
  releaseRequested: boolean;
  lastError: string | null;
  respondedAt: Date | null;
  updatedAt: Date;
  release?: ReleaseFacts | null;
}

/** Computed from the dates rather than `filingDeadline`, so it always follows the current rule. */
export function isfCutoff(f: Pick<FilingFacts, 'estimatedDeparture' | 'estimatedLading'>): Due | null {
  const anchor = f.estimatedDeparture ?? f.estimatedLading;
  if (!anchor) return null;
  return { at: isfFilingDeadline(anchor, f.estimatedLading), basis: f.estimatedLading ? 'LADING' : 'ETD_ESTIMATE' };
}

function inFlight(tx: TransmissionFacts | undefined, now: Date): Classification | null {
  if (!tx) return null;
  if (tx.status === 'UNKNOWN') return { kind: 'cbp_outcome_unknown', lane: 'now', due: null };
  if (tx.status === 'CONDITIONAL') return { kind: 'cbp_conditional', lane: 'now', due: null };
  if (isOverdue(tx, now)) return { kind: 'cbp_no_response', lane: 'now', due: null };
  return null;
}

/** Null when the shipment is past the window in which an entry is expected of it. */
function entryNeededLane(f: FilingFacts, now: Date): Lane | null {
  if (f.filingType !== 'ISF-10') return null;
  if (!f.estimatedArrival) {
    const accepted = (f.acceptedAt ?? f.updatedAt).getTime();
    return now.getTime() - accepted <= ENTRY_NEEDED_UNKNOWN_ARRIVAL_DAYS * DAY ? 'later' : null;
  }
  const daysAway = (f.estimatedArrival.getTime() - now.getTime()) / DAY;
  if (daysAway < -ENTRY_NEEDED_MAX_DAYS_PAST_ARRIVAL) return null;
  if (daysAway <= 0) return 'now';
  return daysAway <= ENTRY_NEEDED_SOON_DAYS ? 'soon' : 'later';
}

function changeRejected(f: FilingFacts): boolean {
  // Native filings only: older rows did not keep these dates consistently.
  if (f.status !== 'accepted' || !f.lastTransmissionId || !f.rejectedAt) return false;
  const lastGood = Math.max(f.acceptedAt?.getTime() ?? 0, f.amendedAt?.getTime() ?? 0);
  return f.rejectedAt.getTime() > lastGood;
}

export function classifyFiling(
  f: FilingFacts,
  ctx: { hasEntry: boolean; abi: boolean; transmission?: TransmissionFacts },
  now: Date,
): Classification | null {
  if (f.status === 'cancelled') return null;
  if (f.pendingAction) return inFlight(ctx.transmission, now);
  if (changeRejected(f)) return { kind: 'isf_change_rejected', lane: 'now', due: null };

  const due = isfCutoff(f);
  const hoursLeft = due ? (due.at.getTime() - now.getTime()) / HOUR : null;

  switch (f.status) {
    // Both stay in Now however old they get: CBP is still owed the ISF.
    case 'rejected':
      return { kind: 'isf_rejected', lane: 'now', due };
    case 'draft':
      if (hoursLeft === null) return { kind: 'isf_no_date', lane: 'soon', due: null };
      if (hoursLeft < 0) return { kind: 'isf_overdue', lane: 'now', due };
      if (hoursLeft <= 24) return { kind: 'isf_due', lane: 'now', due };
      if (hoursLeft <= 72) return { kind: 'isf_due', lane: 'soon', due };
      return { kind: 'isf_draft', lane: 'later', due };
    case 'on_hold':
      return { kind: 'isf_on_hold', lane: 'now', due: null };
    case 'accepted':
    case 'amended': {
      if (!ctx.abi || ctx.hasEntry) return null;
      const lane = entryNeededLane(f, now);
      return lane ? { kind: 'entry_needed', lane, due: null } : null;
    }
    default:
      return null;
  }
}

/** The summary has not gone, or CBP rejected it, so a release sent before it decides what is next. */
export const summaryIsOpen = (e: EntryFacts): boolean => !e.pendingAction && e.cbpState === 'NOT_ON_FILE' && (e.status === 'DRAFT' || e.status === 'REJECTED');

/** What waits for CBP: the summary, or the release before it. */
export const waitingSend = (e: EntryFacts): { lastTransmissionId: string | null } | null =>
  (e.pendingAction ? e : summaryIsOpen(e) && e.release?.pendingAction ? e.release : null);

function classifyRelease(e: EntryFacts, r: ReleaseFacts, tx: TransmissionFacts | undefined, now: Date): Classification | null {
  if (r.pendingAction) return inFlight(tx, now);
  if (r.status === 'REJECTED') return { kind: 'release_rejected', lane: 'now', due: null };
  if (r.status !== 'ACCEPTED') return null;
  const due: Due | null = shownStatus(r) === 'RELEASED' && r.summaryDue ? { at: endOfEasternDay(r.summaryDue), basis: 'SUMMARY' } : null;
  // An older rejection was about the summary and its release together.
  if (e.status === 'REJECTED' && e.respondedAt && r.acceptedAt && e.respondedAt >= r.acceptedAt) return { kind: 'entry_rejected', lane: 'now', due };
  if (!due) return { kind: 'summary_to_send', lane: 'later', due: null };
  const left = workingDaysLeft(r.summaryDue!, now);
  if (left < 0) return { kind: 'summary_late', lane: 'now', due };
  return { kind: 'summary_due', lane: left <= SUMMARY_NOW_DAYS ? 'now' : left <= SUMMARY_SOON_DAYS ? 'soon' : 'later', due };
}

export function classifyEntry(e: EntryFacts, ctx: { transmission?: TransmissionFacts }, now: Date): Classification | null {
  if (e.status === 'CANCELLED') return null;
  if (e.pendingAction) return inFlight(ctx.transmission, now);
  if (summaryIsOpen(e) && e.release) return classifyRelease(e, e.release, ctx.transmission, now);
  // CBP may have deleted the summary; that outranks a release it rejected earlier.
  if (e.onFileUncertain && e.cbpState === 'ON_FILE') return { kind: 'entry_change_rejected', lane: 'now', due: null };
  switch (e.status) {
    case 'ACCEPTED':
      // A rejected delete leaves the status ACCEPTED.
      return e.lastTransmissionId && e.lastError ? { kind: 'entry_change_rejected', lane: 'now', due: null } : null;
    case 'REJECTED':
      return e.cbpState === 'ON_FILE' && e.cargoReleaseStatus === 'REJECTED' && e.entrySummaryStatus !== 'REJECTED'
        ? { kind: 'entry_release_rejected', lane: 'now', due: null }
        : { kind: 'entry_rejected', lane: 'now', due: null };
    case 'DRAFT':
      return { kind: 'entry_draft', lane: 'later', due: null };
    default:
      return null;
  }
}

function assertKnown(status: string, known: readonly string[]): void {
  if (!known.includes(status)) throw new Error(`Dashboard has no mapping for status "${status}"`);
}

/** The one stage a live shipment is in; null when it is finished or aged out. */
export function stageOf(f: FilingFacts | null, entries: EntryFacts[], opts: { abi: boolean; now: Date }): Stage | null {
  if (f) assertKnown(f.status, FILING_STATUSES);
  entries.forEach((e) => assertKnown(e.status, ENTRY_STATUSES));

  const { abi, now } = opts;
  const within = (d: Date | null, days: number) => !!d && now.getTime() - d.getTime() <= days * DAY;
  const live = abi ? entries.filter((e) => e.status !== 'CANCELLED') : [];
  const filing = f && f.status !== 'cancelled' ? f : null;

  if (filing && (filing.pendingAction || ['submitted', 'pending_cbp', 'on_hold'].includes(filing.status))) return 'isf_sent';
  if (live.some((e) => waitingSend(e) || e.status === 'SENDING' || e.status === 'SENT')) return 'entry_sent';
  if (live.some((e) => e.status === 'DRAFT' || e.status === 'REJECTED')) return 'entry_to_send';
  if (live.some((e) => e.status === 'ACCEPTED' && within(e.respondedAt ?? e.updatedAt, ACCEPTED_LOOKBACK_DAYS))) return 'accepted';
  if (!filing) return null;
  if (filing.status === 'draft' || filing.status === 'rejected') return 'isf_to_send';
  if (!abi) return within(filing.acceptedAt ?? filing.updatedAt, ACCEPTED_LOOKBACK_DAYS) ? 'accepted' : null;
  return live.length === 0 && entryNeededLane(filing, now) ? 'entry_needed' : null;
}

const LANE_RANK: Record<Lane, number> = { now: 0, soon: 1, later: 2 };

export const REJECTED_KINDS: ReadonlySet<ActionKind> = new Set(['isf_rejected', 'isf_change_rejected', 'entry_rejected', 'entry_change_rejected', 'entry_release_rejected', 'release_rejected']);
const pressing = (kind: ActionKind) => (kind === 'isf_overdue' || kind === 'summary_late' || REJECTED_KINDS.has(kind) ? 0 : 1);

interface Ranked { kind: ActionKind; lane: Lane; due: Due | null; occurredAt: Date; id: string }

/** Lane, rejected and overdue first, earliest due, newest, then id so the order never wobbles. */
export function compareActions(a: Ranked, b: Ranked): number {
  return LANE_RANK[a.lane] - LANE_RANK[b.lane]
    || pressing(a.kind) - pressing(b.kind)
    || (a.due?.at.getTime() ?? Infinity) - (b.due?.at.getTime() ?? Infinity)
    || b.occurredAt.getTime() - a.occurredAt.getTime()
    || a.id.localeCompare(b.id);
}
