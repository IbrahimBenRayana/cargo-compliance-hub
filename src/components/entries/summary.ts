/**
 * The one sentence at the top of an entry: its state, and what that asks of
 * the filer. CBP answers the summary and the release request separately, so
 * each is named as CBP answered it. Nothing here says cleared or released.
 */
import type { AbiDocument } from '@/api/client';
import { summaryEndedByCbp } from '@/lib/entryLifecycle';
import { cbpSystemFailed, replacementRejected } from './cbpErrors';
import { day, liveRelease, releaseOnFile, summaryDue, summaryStatus } from './release';
import { stamp, type Summary } from '@/components/shipment-detail/summary';

const PART: Record<string, string> = { ACCEPTED: 'accepted', REJECTED: 'rejected' };
const on = (iso: string | null | undefined, verb: string) => (iso ? `${verb} ${stamp(iso)}.` : null);
const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(' ') || null;

/** While only the release has gone out. */
function summarizeRelease(doc: AbiDocument): Summary | null {
  const r = liveRelease(doc);
  if (!r || summaryStatus(doc) !== 'DRAFT') return null;
  const due = summaryDue(r);
  switch (r.status) {
    case 'SENT':
      return { tone: 'info', title: 'Release sent to CBP. Waiting for the answer.', detail: 'The entry summary has not been sent.' };
    case 'REJECTED':
      return { tone: 'urgent', title: 'CBP rejected the release.', detail: 'The entry summary has not been sent. Correct the entry and send the release again.' };
    case 'ACCEPTED':
      return { tone: 'info', title: 'CBP accepted the release. The goods are not released yet.', detail: 'The entry summary has not been sent.' };
    case 'RELEASED':
      return {
        tone: due?.tone ?? 'info', title: `CBP released the goods on ${day(r.releaseDate!)}.`,
        detail: due ? `${due.text}, ${due.left}.` : 'The entry summary has not been sent.',
      };
    default: return null;
  }
}

export function summarizeEntry(doc: AbiDocument): Summary {
  const first = summarizeRelease(doc);
  if (first) return first;
  const release = liveRelease(doc);
  const pending = doc.pendingAction === 'REPLACE' ? "A replacement sent since is waiting for CBP's answer."
    : doc.pendingAction === 'DELETE' ? "A deletion sent since is waiting for CBP's answer."
    : null;
  // CBP can delete the accepted summary when it rejects its replacement (server: cbp/entryVerdicts.ts).
  if (replacementRejected(doc)) {
    return { tone: 'urgent', title: 'CBP rejected your replacement.', detail: 'CBP may have deleted the version it accepted before. The reasons are below. Fix the entry and send it again now, or check it in ACE.' };
  }
  switch (doc.status) {
    case 'DRAFT':
      return { tone: 'calm', title: 'Draft, not sent to CBP yet.', detail: null };
    case 'SENDING':
      return { tone: 'info', title: 'Sending to CBP.', detail: null };
    case 'SENT':
      return { tone: 'info', title: release ? 'Entry summary sent to CBP. Waiting for the answer.' : 'Sent to CBP. Waiting for the answer.', detail: on(doc.sentAt, 'Sent') };
    case 'ACCEPTED': {
      const parts = [
        doc.entrySummaryStatus && `entry summary ${PART[doc.entrySummaryStatus] ?? doc.entrySummaryStatus.toLowerCase()}`,
        doc.releaseRequested && doc.cargoReleaseStatus && `cargo release ${PART[doc.cargoReleaseStatus] ?? doc.cargoReleaseStatus.toLowerCase()}`,
      ].filter(Boolean).join(', ');
      const answered = parts ? `${parts.charAt(0).toUpperCase()}${parts.slice(1)}.` : null;
      if (release) {
        return {
          tone: 'done', title: 'CBP accepted the entry summary.',
          detail: join(on(doc.respondedAt, 'Accepted'), release.releaseDate ? `CBP released the goods on ${day(release.releaseDate)}.` : 'CBP has not released the goods yet.', pending),
        };
      }
      return { tone: 'done', title: 'CBP accepted this entry.', detail: join(on(doc.respondedAt, 'Accepted'), answered, pending) };
    }
    case 'REJECTED':
      // CBP rejected a summary it had accepted (server: cbp/entryVerdicts.ts).
      if (doc.cbpState === 'ON_FILE' && doc.entrySummaryStatus === 'REJECTED') {
        return { tone: 'urgent', title: 'CBP rejected this entry after accepting it.', detail: "You have 2 working days to respond. CBP's message is in the CBP activity below. Correct the entry and send a replacement." };
      }
      if (doc.cbpState === 'ON_FILE' && doc.cargoReleaseStatus === 'REJECTED') {
        return { tone: 'urgent', title: 'CBP rejected the cargo release request.', detail: 'CBP accepted the entry summary. The reasons are below. Correct the entry and send a replacement.' };
      }
      if (cbpSystemFailed(doc)) {
        return { tone: 'urgent', title: "CBP's system failed. This entry was not processed.", detail: 'CBP named no error in the entry. Wait a few minutes, then send it again.' };
      }
      if (releaseOnFile(release)) {
        const due = summaryDue(release);
        return { tone: 'urgent', title: 'CBP rejected the entry summary.', detail: join('The release stands. The reasons are below.', due && `${due.text}, ${due.left}.`) };
      }
      return { tone: 'urgent', title: 'CBP rejected this entry.', detail: "CBP's reasons are below. Correct the entry and send it again." };
    case 'CANCELLED':
      if (doc.cargoReleaseStatus === 'CANCELLED') {
        // Written by server/src/services/cbp/entryStatusNotices.ts: "Cancelled by CBP: <notice> (<reason>)".
        const reason = /^Cancelled by CBP: [^(]*\((.+)\)$/.exec(doc.lastError ?? '')?.[1];
        return {
          tone: 'urgent', title: 'CBP cancelled this entry.',
          detail: join(reason ? `CBP's reason: ${reason}.` : null, 'It cannot be changed. File a new entry if the goods still need one.'),
        };
      }
      if (doc.cbpState !== 'DELETED' && summaryEndedByCbp(doc)) {
        return {
          tone: 'urgent', title: `CBP ${doc.entrySummaryStatus === 'INACTIVATED' ? 'inactivated' : 'cancelled'} this entry.`,
          detail: 'CBP does this when the filer asks for it. If you did not, contact CBP. The entry cannot be changed. File a new entry if the goods still need one.',
        };
      }
      return { tone: 'calm', title: 'This entry was cancelled.', detail: null };
    default:
      return { tone: 'calm', title: String(doc.status), detail: null };
  }
}
