/** What a request is about where the page itself does not show it: a correction not saved yet, or an event. */
import { AMENDMENT_OPTIONS } from '@/components/air-manifest/airStatus';
import { stamp } from '@/components/shipment-detail/summary';
import { INBOND_EVENT_ACTION_MAP } from '@/data/inbondEnums';
import { proposedChanges } from '@/lib/isfAmendment';
import type { ApprovalPast } from '@/types/approval';

export function Proposed({ of }: { of: NonNullable<ApprovalPast['proposed']> }) {
  const { edits, held, amendment, event, document } = of;
  const changes = edits ? proposedChanges(held ?? {}, edits) : [];
  const about = event && INBOND_EVENT_ACTION_MAP[event.action];
  return (
    <div className="mt-2 space-y-1.5 text-[13px]">
      {about && <p><span className="font-medium">{about.label}{about.scope ? `, ${about.scope}` : ''}.</span> Occurred {stamp(event.occurredAt)}.</p>}
      {document && (
        <p className="break-words"><span className="font-medium">{document.name}:</span> {document.fileName}{document.replaces ? ', in place of one CBP has' : ''}.{document.request === 'UNSOLICITED' ? '' : document.request === 'UNKNOWN' ? ' CBP asked for it.' : ` CBP asked for it: ${document.request}.`}{document.forCorrection ? ' The next correction of the entry names it.' : ''}{!!document.agencyNames?.length && <> <span className="font-medium">Also for:</span> {document.agencyNames.join(', ')}.</>}</p>
      )}
      {amendment && <p><span className="font-medium">Reason for CBP:</span> {AMENDMENT_OPTIONS.find((o) => o.code === amendment)?.label ?? amendment}</p>}
      {changes.length > 0 && (
        <section aria-label="Proposed changes">
          <p className="font-medium">{changes.length} proposed {changes.length === 1 ? 'change' : 'changes'}, not on this shipment yet</p>
          <dl className="mt-1.5 divide-y divide-border/70 rounded-lg border border-border/70 bg-card">
            {changes.map((c) => (
              <div key={c.label} className="grid gap-x-4 px-3 py-2 sm:grid-cols-[150px_minmax(0,1fr)]">
                <dt className="font-medium">{c.label}</dt>
                <dd className="min-w-0 break-words"><span className="text-muted-foreground">Was </span>{c.from || 'empty'}<br /><span className="text-muted-foreground">Now </span>{c.to || 'removed'}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
