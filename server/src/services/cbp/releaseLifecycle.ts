/**
 * The life of a cargo release filed before its summary (cargo_releases;
 * docs/specs/release-first.md). Pure rules: who may send what, and what CBP's
 * answers make of it. "Accepted" is CBP taking the message; "released" is CBP
 * letting the goods go, and only CBP's own release date says so.
 */
import type { StatusNotice } from './responses.js';
import { cbpDay } from './summaryDue.js';

export interface ReleaseState {
  /** NOT_SENT: a first send that never left us. */
  status: 'NOT_SENT' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  cbpState: 'NOT_ON_FILE' | 'ON_FILE' | 'CANCELLED';
  pendingAction: 'ADD' | null;
  acceptedAt: Date | null;
  givenUpAt: Date | null;
  /** YYYYMMDD, as CBP names it. */
  releaseDate: string | null;
}

/** What the entry must say for a release to go before its summary. */
export interface EntryState {
  status: string;
  cbpState: string;
  pendingAction: string | null;
  /** Null for one that never went through our own CBP connection. */
  lastTransmissionId?: string | null;
}

type Allowed = { ok: true } | { ok: false; reason: string };
const no = (reason: string): Allowed => ({ ok: false, reason });

/** Whether the entry is on the release-first path. One that never left us or was given up leaves it free to be filed together. */
export const isLive = (r: ReleaseState | null): r is ReleaseState => !!r && !r.givenUpAt && r.status !== 'NOT_SENT';

/** Number, type and port are CBP's key to the entry while it has, or may have, the release. */
export const locksEntry = (r: ReleaseState | null): boolean => isLive(r) && (r.pendingAction !== null || r.cbpState !== 'NOT_ON_FILE');

export const shownStatus = (r: ReleaseState): ReleaseState['status'] | 'RELEASED' =>
  r.status === 'ACCEPTED' && r.releaseDate ? 'RELEASED' : r.status;

export function canSendRelease(entry: EntryState, r: ReleaseState | null): Allowed {
  if (r?.pendingAction) return no("The release is already waiting for CBP's response.");
  if (r?.cbpState === 'CANCELLED') return no('CBP cancelled this release. Its entry number cannot be used again; file a new entry.');
  if (r?.cbpState === 'ON_FILE') return no('CBP already has this release on file.');
  if (entry.pendingAction || entry.cbpState !== 'NOT_ON_FILE' || !['DRAFT', 'REJECTED'].includes(entry.status)) {
    return no('The summary of this entry was already sent, so a release cannot go before it.');
  }
  // Its summary could never follow: only an entry we sent ourselves can be sent again.
  if (entry.status === 'REJECTED' && entry.lastTransmissionId === null) return no('This entry was sent on the legacy filing route, so a separate release cannot go for it.');
  return { ok: true };
}

/** Whether the summary may go, and whether it asks CBP to certify it for release. */
export function summaryAfter(r: ReleaseState | null): { ok: true; certify: boolean } | { ok: false; reason: string } {
  if (!isLive(r)) return { ok: true, certify: true };
  if (r.cbpState === 'CANCELLED') return { ok: false, reason: 'CBP cancelled this release. Its entry number cannot be used again; file a new entry.' };
  if (r.cbpState === 'ON_FILE' && !r.pendingAction) return { ok: true, certify: false };
  if (r.pendingAction) return { ok: false, reason: "Wait for CBP's response to the release before you send the summary." };
  return { ok: false, reason: 'CBP rejected the release. Correct it and send it again, or give it up to file release and summary together.' };
}

/** Only one CBP never took: after that, its number belongs to the release. */
export const canGiveUp = (r: ReleaseState | null): boolean =>
  isLive(r) && r.status === 'REJECTED' && r.cbpState === 'NOT_ON_FILE' && !r.pendingAction && !r.acceptedAt;

/**
 * CBP's answer (SX) to a send of the release. Null: it changes nothing. An
 * acceptance counts whatever we made of the send since (rejected, never left,
 * not received): not knowing that CBP has a release is how it is filed twice.
 */
export function afterAnswer(r: ReleaseState, verdict: 'ACCEPTED' | 'REJECTED', at: Date): Partial<ReleaseState> | null {
  if (r.cbpState !== 'NOT_ON_FILE') return null;
  if (!r.pendingAction && verdict === 'REJECTED') return null;
  return verdict === 'ACCEPTED'
    ? { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, acceptedAt: r.acceptedAt ?? at }
    : { status: 'REJECTED', pendingAction: null };
}

/** SO60 disposition: CBP let the goods go. */
export const RELEASED = '98';
const DATE_UPDATE = '22';
/** Release suspended, not released. */
const NOT_RELEASED = new Set(['99', '29']);
/** Release origin 99: CBP removed the date. */
const DATE_REMOVED = '99';

const sentAt = (n: StatusNotice) => `${cbpDay(n.date) ?? ''}${n.time.trim().padStart(4, '0')}`;

/**
 * The release date that stands after all of CBP's notices on this release, or
 * null. Always worked out from every notice, in CBP's order and not in the
 * order they reached us: a late or repeated message then cannot bring back an
 * older date.
 */
export function releaseDateFrom(notices: StatusNotice[]): string | null {
  let date: string | null = null;
  for (const n of [...notices].sort((a, b) => sentAt(a).localeCompare(sentAt(b)))) {
    if (NOT_RELEASED.has(n.code) || n.releaseOrigin === DATE_REMOVED) date = null;
    // An update alone is no release.
    else if (n.code === RELEASED || (n.code === DATE_UPDATE && date)) date = cbpDay(n.releaseDate ?? '') ?? (n.code === RELEASED ? cbpDay(n.date) ?? date : date);
  }
  return date;
}
