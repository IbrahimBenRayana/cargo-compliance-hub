/**
 * An entry whose cargo release goes to CBP before its summary
 * (docs/specs/release-first.md). The rules are the server's; this reads its
 * answers. "Accepted" is CBP taking the message, "released" is CBP letting the
 * goods go: only a release date from CBP says the second.
 */
import type { AbiDocument, CargoReleaseView } from '@/api/client';
import type { Tone } from '@/components/dashboard/tones';

export type Filing = 'together' | 'release';

/** Where the release stands; null when the entry is filed together with it. */
export function liveRelease(doc: Pick<AbiDocument, 'cargoRelease'> | undefined): CargoReleaseView | null {
  return doc?.cargoRelease?.live ? doc.cargoRelease : null;
}
export const releaseOnFile = (r: CargoReleaseView | null): boolean => r?.cbpState === 'ON_FILE' && !r.pendingAction;

/** Number, type and port cannot change: CBP knows the release by them. An entry that has moved away from it can still go back. */
export function keyLocked(doc: AbiDocument | undefined): boolean {
  const r = doc?.cargoRelease;
  if (!doc || !r?.locksEntry) return false;
  return r.entryNumber === (doc.entryNumber ?? '').replace(/-/g, '').toUpperCase()
    && (r.entryType ?? doc.entryType) === doc.entryType && (r.portOfEntry ?? doc.portOfEntry) === doc.portOfEntry;
}

/** What sending only the release means, before the filer confirms it. */
export const RELEASE_GOES = 'Only the cargo release goes. You can keep working on the summary, but the entry number, entry type and port of entry stay as they are. An accepted release can only be corrected in CBP\u2019s ACE Portal.';

/** The summary on its own. A rejection older than the release was about the two together, so the summary counts as not sent. */
export function summaryStatus(doc: Pick<AbiDocument, 'status' | 'cbpState' | 'pendingAction' | 'respondedAt' | 'cargoRelease'>): AbiDocument['status'] {
  const r = liveRelease(doc);
  if (!r || doc.status !== 'REJECTED' || doc.pendingAction || doc.cbpState === 'ON_FILE') return doc.status;
  return r.acceptedAt && doc.respondedAt && doc.respondedAt >= r.acceptedAt ? 'REJECTED' : 'DRAFT';
}

/** What to call the entry while only its release has gone out; null once the summary has a status of its own. */
export function releaseStatus(doc: Parameters<typeof summaryStatus>[0]): string | null {
  const r = liveRelease(doc);
  return r && summaryStatus(doc) === 'DRAFT' ? (r.status === 'RELEASED' ? r.status : `RELEASE_${r.status}`) : null;
}

const TYPES = ['01', '03', '11'];
/** Vessel, rail, truck and air (server: cbp/releaseInput.ts). */
const MODES = ['10', '11', '20', '21', '30', '31', '40', '41'];
export const canGoFirst = (entry: { entryType?: string; modeOfTransport?: string }): boolean =>
  TYPES.includes(entry.entryType ?? '') && MODES.includes(entry.modeOfTransport ?? '');

/** What only the summary needs, by the keys of abi-wizard/validators.ts (server: SUMMARY_ONLY in cbp/nativeRelease.ts). */
const SUMMARY_ONLY = /^(payment\.|dates\.|firms$|location\.destinationStateUS$|ports\.|quantityUOM$|invoices\.\d+\.(purchaseOrder|invoiceNumber|exportDate|relatedParties|countryOfExport)$|invoices\.\d+\.items\.\d+\.(sku$|quantity1|quantity2|weight|chargesUsd|adCvdCases))/;
export const releaseErrors = (errors: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(errors).filter(([field]) => !SUMMARY_ONLY.test(field)));

/** CBP's day, YYYYMMDD, as "Mar 15, 2027". */
export const day = (ymd: string): string =>
  new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))))
    .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** How the summary's due date stands; null before CBP names a release date. */
export function summaryDue(r: CargoReleaseView | null): { text: string; left: string; tone: Tone } | null {
  if (!r?.summaryDue || r.summaryDaysLeft === null) return null;
  const n = r.summaryDaysLeft;
  const days = `${Math.abs(n)} working day${Math.abs(n) === 1 ? '' : 's'}`;
  return {
    text: `Summary due by ${day(r.summaryDue)}`,
    left: n < 0 ? `${days} late` : n === 0 ? 'due today' : `${days} left`,
    tone: n < 0 ? 'urgent' : n <= 5 ? 'soon' : 'info',
  };
}

/** The entry without a rejection that is older than its release: that one was about the two together. */
export const withoutOldRejection = (doc: AbiDocument): AbiDocument =>
  (doc.status === 'REJECTED' && summaryStatus(doc) === 'DRAFT' ? { ...doc, status: 'DRAFT', lastError: null, rejectedPayload: null, respondedAt: null } : doc);

/** The entry as EntryRejection reads it, when what went wrong was the release and not the summary. */
export function releaseProblem(doc: AbiDocument): AbiDocument | null {
  const r = doc.cargoRelease;
  if (!r?.lastError || r.givenUpAt || r.cbpState !== 'NOT_ON_FILE' || summaryStatus(doc) !== 'DRAFT') return null;
  return { ...doc, status: 'DRAFT', lastError: r.lastError, pendingAction: r.pendingAction, cbpState: 'NOT_ON_FILE', rejectedPayload: null, respondedAt: null, onFileUncertain: false };
}
