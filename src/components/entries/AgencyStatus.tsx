/**
 * FDA (and other agency) status on an entry, as CBP passed it on in its SO and
 * UC notifications (FDA PGA spec, "FDA status in the inbox"). Labels come from
 * the server, fixed from CBP's code table; a code outside it is shown verbatim.
 * Nothing here says approved or cleared: "may proceed" carries its note.
 */
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Hourglass } from '@/components/icons';
import { TINT, type Tone } from '@/components/dashboard/tones';
import { abiDocumentsApi, type EntryPgaStatus, type PgaEventView, type PgaLineTimeline, type PgaSummary } from '@/api/client';
import { cn } from '@/lib/utils';

const PILL = 'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-medium';

const CATEGORY_TONE: Record<PgaEventView['category'], Tone> = { action: 'soon', review: 'info', proceed: 'calm' };
const CATEGORY_ICON = { action: AlertTriangle, review: Hourglass, proceed: CheckCircle2 } as const;

const SUMMARY_TEXT: Record<PgaSummary['state'], string> = { ACTION: 'needs you', REVIEW: 'in review', PROCEED: 'may proceed' };
const SUMMARY_TONE: Record<PgaSummary['state'], Tone> = { ACTION: 'soon', REVIEW: 'info', PROCEED: 'calm' };

const AGENCY_NAMES: Record<string, string> = { FDA: 'FDA', NHT: 'NHTSA', EPA: 'EPA', APH: 'APHIS', FSI: 'FSIS' };
const agencies = (codes: string[]) => codes.map((c) => AGENCY_NAMES[c] ?? c).join(', ');

/** CBP sends the agency's action time with no zone: it is shown as sent (stored as if UTC, read back the same way). */
const fmt = (ts: string) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

/** The small chip for the entries list and the CBP activity card. */
export function AgencyStatusPill({ summary, className }: { summary: PgaSummary; className?: string }) {
  const text = `${agencies(summary.agencies)}: ${SUMMARY_TEXT[summary.state]}`;
  return <span className={cn(PILL, TINT[SUMMARY_TONE[summary.state]], className)} title={`Agency status: ${text}`}>{text}</span>;
}

function lineName(l: PgaLineTimeline): string {
  const range = (a: number | null, b: number | null) => (a == null ? null : b != null && b !== a ? `${a}-${b}` : String(a));
  const cbp = range(l.cbpLineStart, l.cbpLineEnd);
  return [cbp ? `Line ${cbp}` : 'Entry', `${l.agencyName}${l.programCode ? ` ${l.programCode}` : ''}`].join(' · ');
}

function Comments({ comments }: { comments: string[] }) {
  const said = comments.filter((c) => c.trim());
  if (said.length === 0) return null;
  return <p className="mt-1.5 whitespace-pre-line font-mono text-[12px] text-foreground">{said.join('\n')}</p>;
}

function Line({ line }: { line: PgaLineTimeline }) {
  const { current } = line;
  const Icon = CATEGORY_ICON[current.category];
  const earlier = line.history.filter((h) => h.id !== current.id);
  return (
    <li className="py-3.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[13px] font-medium text-muted-foreground">{lineName(line)}</span>
        <span className={cn(PILL, TINT[CATEGORY_TONE[current.category]])}>
          <Icon className="h-3 w-3" aria-hidden />
          {current.label}
        </span>
        <span className="text-[12px] tabular-nums text-muted-foreground">{fmt(current.actionAt)}</span>
      </div>
      {current.note && <p className="mt-1 text-[12.5px] text-muted-foreground">{current.note}</p>}
      <Comments comments={current.comments} />
      {current.answerAt && (
        <a href={current.answerAt.url} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-medium text-primary hover:underline">
          {current.answerAt.label} <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      )}
      {line.pnConfirmation && (
        <p className="mt-1 text-[12.5px] text-muted-foreground">Prior Notice confirmation <span className="font-mono text-foreground">{line.pnConfirmation}</span></p>
      )}
      {earlier.length > 0 && (
        <details className="mt-2 text-[12.5px]">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Earlier statuses ({earlier.length})</summary>
          <ol className="mt-2 space-y-2 border-l-2 border-border pl-3">
            {earlier.map((h) => (
              <li key={h.id}>
                <span className="font-medium text-foreground">{h.label}</span>{' '}
                <span className="tabular-nums text-muted-foreground">{fmt(h.actionAt)}</span>
                <Comments comments={h.comments} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}

/** The entry page card: one row per line the agency spoke about, its latest status first. */
export function EntryAgencyStatus({ entryId }: { entryId: string }) {
  const { data } = useQuery<EntryPgaStatus>({
    queryKey: ['abi-document', entryId, 'pga-status'],
    queryFn: () => abiDocumentsApi.pgaStatus(entryId),
  });
  if (!data || data.lines.length === 0) return null;
  const names = agencies(data.summary?.agencies ?? []);
  return (
    <section aria-labelledby="agency-status-title" className="rounded-xl border border-border/70 bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="agency-status-title" className="text-[15px] font-semibold">{names || 'Agency'} status</h2>
        {data.summary && <AgencyStatusPill summary={data.summary} />}
      </div>
      <p className="mt-1 text-[13px] text-muted-foreground">
        What {names || 'the agency'} decided, as CBP passed it on. Notices {names || 'the agency'} sends you directly do not appear here.
      </p>
      <ul className="mt-4 divide-y divide-border/70">
        {data.lines.map((l) => <Line key={l.key} line={l} />)}
      </ul>
    </section>
  );
}
