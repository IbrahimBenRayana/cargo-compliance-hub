/** The cargo release and the entry summary of one entry, each with its own state, when the release goes first. */
import type { AbiDocument } from '@/api/client';
import { TINT } from '@/components/dashboard/tones';
import { stamp } from '@/components/shipment-detail/summary';
import { cn } from '@/lib/utils';
import { shownStatus } from './cbpErrors';
import { EntryStatusPill } from './EntryStatus';
import { day, liveRelease, releaseOnFile, summaryDue, summaryStatus } from './release';

function Row({ name, status, aside, children }: { name: string; status: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="border-t border-border/70 px-5 py-4 first:border-t-0 sm:grid sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-x-6">
      <h3 className="text-[13.5px] font-semibold">{name}</h3>
      <div className="mt-1 min-w-0 sm:mt-0">
        <div className="flex flex-wrap items-center gap-2">
          <EntryStatusPill status={status} />
          {aside}
        </div>
        <p className="mt-1.5 text-[13px]">{children}</p>
      </div>
    </li>
  );
}

export function ReleaseAndSummary({ doc }: { doc: AbiDocument }) {
  const r = liveRelease(doc);
  if (!r) return null;
  const summary = summaryStatus(doc);
  const due = ['DRAFT', 'REJECTED'].includes(summary) && doc.cbpState !== 'ON_FILE' ? summaryDue(r) : null;

  const release: Record<string, string> = {
    SENT: "Waiting for CBP's answer.",
    REJECTED: "CBP did not take it. Correct it and send it again, or file it together with the summary.",
    ACCEPTED: `${r.acceptedAt ? `CBP accepted it ${stamp(r.acceptedAt)}. ` : ''}CBP has not released the goods yet.`,
    RELEASED: r.releaseDate ? `CBP released the goods on ${day(r.releaseDate)}.` : '',
    CANCELLED: 'CBP cancelled it. Its entry number cannot be used again.',
  };
  const text = {
    DRAFT: due ? 'Complete it and send it to CBP.'
      : r.status === 'CANCELLED' ? 'It cannot be sent under this entry number.'
      : releaseOnFile(r) ? 'You can complete and send it now. Its due date shows here once CBP releases the goods.'
      : 'You can fill it in now, and send it once CBP accepts the release.',
    SENDING: 'Sending to CBP.',
    SENT: "Waiting for CBP's answer.",
    ACCEPTED: `${doc.respondedAt ? `CBP accepted it ${stamp(doc.respondedAt)}.` : 'CBP accepted it.'}`,
    REJECTED: 'CBP rejected it. Correct it and send it again.',
    CANCELLED: 'It cannot be sent any more.',
  }[summary as string] ?? '';

  return (
    <section aria-labelledby="release-summary-title" className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
      <h2 id="release-summary-title" className="border-b border-border/70 px-5 py-3.5 text-[15px] font-semibold">Release and summary</h2>
      <ul>
        <Row name="Cargo release" status={r.status}>
          {release[r.status]}
          {releaseOnFile(r) && <span className="text-muted-foreground"> To correct or cancel it, use CBP&apos;s ACE Portal.</span>}
        </Row>
        <Row
          name="Entry summary"
          status={summary === 'DRAFT' ? 'NOT_SENT' : shownStatus({ ...doc, cargoRelease: null })}
          aside={due && <span className={cn('rounded-md px-2 py-0.5 text-[12px] font-medium', TINT[due.tone])}>{due.text}, {due.left}</span>}
        >
          {text}
        </Row>
      </ul>
    </section>
  );
}
