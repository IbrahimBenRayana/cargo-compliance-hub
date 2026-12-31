import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { entryAnswerPoll } from '@/hooks/useAbiDocument';
import { CheckCircle2, XCircle, Clock, Loader2, Send, AlertTriangle, Info } from '@/components/icons';
import { TINT, type Tone } from '@/components/dashboard/tones';
import { abiDocumentsApi, filingsApi } from '@/api/client';
import type { ABIDocumentDraft, CbpConditionView, CbpResponseSummary, CbpTransmissionView, EntryCbpActivity, FilingCbpActivity } from '@/api/client';
import { explainCondition, replacementRejected } from '@/components/entries/cbpErrors';
import { summaryEndedByCbp } from '@/lib/entryLifecycle';
import { cn } from '@/lib/utils';
import { AgencyStatusPill } from '@/components/entries/AgencyStatus';

/**
 * Live CBP activity for a native ISF or entry (audit UFF-06, FNA-09): what was
 * transmitted, when, and what CBP answered, in CBP's own words. No timers
 * and no simulated steps; it refreshes only while CBP's answer is pending.
 */

const ACTION_LABEL: Record<string, string> = { A: 'Add', R: 'Replace', D: 'Delete' };

const fmt = (ts: string | null) => (ts ? new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/** Each answer in the app's colours: green accepted, red rejected, blue sent, amber unknown. */
const STATUS_LOOK: Record<string, { icon: typeof Send; tone: Tone }> = {
  ACCEPTED: { icon: CheckCircle2, tone: 'done' },
  REJECTED: { icon: XCircle, tone: 'urgent' },
  FAILED: { icon: XCircle, tone: 'urgent' },
  UNKNOWN: { icon: AlertTriangle, tone: 'soon' },
  NOT_RECEIVED: { icon: XCircle, tone: 'calm' },
  SENT: { icon: Clock, tone: 'info' },
  CONDITIONAL: { icon: Info, tone: 'info' },
  QUEUED: { icon: Send, tone: 'calm' },
};

const STATUS_TEXT: Record<string, string> = {
  QUEUED: 'Preparing',
  SENT: 'Sent, waiting for CBP',
  ACCEPTED: 'Accepted by CBP',
  REJECTED: 'Rejected by CBP',
  CONDITIONAL: 'CBP responded',
  FAILED: 'Not sent',
  UNKNOWN: 'Outcome unknown, waiting for CBP',
  NOT_RECEIVED: 'CBP did not receive this',
};

const PILL = 'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium';

/** A status notice carries CBP's own date and time (MMDDYY, HHMM). */
type StatusNotice = { code: string; date: string; time: string };
interface DatedCondition { c: CbpConditionView; when: string; iso: string }

const DAY = 86_400_000;
/** What CBP writes on its own, about something else than the error at the top of the page. */
const NOTICES = ['cargo-release-status', 'entry-summary-status'];

/** CBP's answers newest first: a notice by the date CBP put on it, anything else by when it reached us. */
function datedConditions(t: CbpTransmissionView): DatedCondition[] {
  const rows = t.inbound.flatMap((m, message) => {
    const received = Date.parse(m.receivedAt);
    const notices = (m.parsed as (CbpResponseSummary & { notices?: StatusNotice[] }) | null)?.notices;
    return (m.parsed?.conditions ?? []).map((c, i) => {
      const n = notices?.[i];
      const d = /^(\d{2})(\d{2})(\d{2})$/.exec(n?.date.trim() ?? '');
      if (!n || !d) return { c, when: fmt(m.receivedAt), iso: m.receivedAt, at: received, message, notice: false };
      const [hh, mm] = /^\d{4}$/.test(n.time) ? [n.time.slice(0, 2), n.time.slice(2)] : ['00', '00'];
      const day = Date.UTC(2000 + Number(d[3]), Number(d[1]) - 1, Number(d[2]));
      const date = new Date(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
      return {
        // The date stands beside the notice, so it does not need repeating in its text.
        c: { ...c, explanation: c.explanation?.replace(/(?:^|\. )From CBP, \w{3} \d{1,2}, \d{4}$/, '') || undefined },
        when: hh + mm === '0000' ? date : `${date}, ${hh}:${mm}`,
        iso: new Date(day).toISOString().slice(0, 10),
        at: received >= day && received < day + DAY ? received : day + (Number(hh) * 60 + Number(mm)) * 60_000,
        message,
        notice: true,
      };
    });
  });
  // Errors of one answer keep CBP's order. Notices are events: CBP lists the reason before the result.
  return rows.map((r, i) => ({ ...r, i })).sort((x, y) => y.at - x.at || (x.message === y.message && !x.notice ? x.i - y.i : y.i - x.i));
}

/** The notices a document answers (server: dis/requests.ts). */
const WANTS_DOCUMENT: Record<string, string[]> = { 'cargo-release-status': ['84', '85', '96'], 'entry-summary-status': ['1', '2'] };

function Condition({ row, entry, payload, brief, documents }: {
  row: DatedCondition;
  /** Entries explain the code in plain words; the ISF keeps CBP's explanation. */
  entry: boolean;
  payload?: ABIDocumentDraft;
  /** Explained in full at the top of the page. */
  brief: boolean;
  /** Documents can be sent from this page. */
  documents: boolean;
}) {
  const { c } = row;
  const tone: Tone = c.blocking ? 'urgent' : 'info';
  const Icon = c.blocking ? XCircle : Info;
  const x = entry ? explainCondition(c, payload) : null;
  const explanation = !x ? c.explanation : x.what ? null : x.cbpExplanation;
  const meaning = x ? [x.what, x.next].filter(Boolean).join(' ') : c.guidance;
  return (
    <li className={cn('rounded-lg p-3 text-[13px]', c.blocking ? 'bg-urgent-tint' : 'bg-info-tint')}>
      <div className="flex items-start gap-2.5">
        <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', c.blocking ? 'text-urgent' : 'text-info')} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium text-foreground">
            <span data-code className={cn('mr-1.5 rounded px-1 py-px font-mono text-[11.5px]', TINT[tone])}>{c.code}</span>
            {c.narrative}
          </p>
          <p className="mt-0.5 text-[12px] text-foreground/75">
            <time dateTime={row.iso} className="tabular-nums">{row.when}</time>{x?.where && ` \u00b7 ${x.where}`}
          </p>
          {!brief && explanation && <p className="mt-1 break-words text-[12.5px] text-foreground/75">{explanation}</p>}
          {!brief && meaning && <p className="mt-1 text-[12.5px] text-foreground">{meaning}</p>}
          {documents && WANTS_DOCUMENT[c.source ?? '']?.includes(c.code) && <Link to={{ hash: '#documents' }} className="mt-1 inline-block text-[12.5px] font-medium underline underline-offset-2">Send documents</Link>}
          {!entry && c.audience === 'operations' && (
            <p className="mt-1 text-[12.5px] text-muted-foreground">This is about our connection, not your data. MyCargoLens has been alerted.</p>
          )}
        </div>
      </div>
    </li>
  );
}

/** What CBP can do to a summary it accepted, by the code of its notice; an end is final (server: cbp/entryVerdicts.ts). */
const UNDONE: Record<string, string> = { 4: 'rejected', 5: 'inactivated', 6: 'cancelled' };

/** What became of a message: CBP's answer, or what CBP did to the entry later. */
function outcomeOf(t: CbpTransmissionView, closed: boolean, cancelledByCbp: boolean): { text: string; look: { icon: typeof Send; tone: Tone } } {
  const look = STATUS_LOOK[t.status] ?? STATUS_LOOK.QUEUED;
  const unanswered = t.status === 'SENT' || t.status === 'UNKNOWN';
  const noticed = t.inbound.some((m) => m.parsed?.application === 'SO' && m.parsed.conditions.some((c) => c.code === '23'));
  if (noticed || (cancelledByCbp && unanswered)) {
    return { text: t.status === 'ACCEPTED' ? 'Accepted, then cancelled by CBP' : 'Cancelled by CBP', look: STATUS_LOOK.REJECTED };
  }
  const acceptedAt = t.status === 'ACCEPTED' && t.inbound.find((m) => m.parsed?.application === 'AX' && m.parsed.verdict === 'ACCEPTED')?.receivedAt;
  const since = acceptedAt ? t.inbound.filter((m) => m.parsed?.application === 'UC' && m.receivedAt >= acceptedAt).flatMap((m) => m.parsed!.conditions) : [];
  const undone = [6, 5, 4].filter((code) => since.some((c) => c.code === String(code))).map((code) => UNDONE[code])[0];
  if (undone) return { text: `Accepted, then ${undone} by CBP`, look: STATUS_LOOK.REJECTED };
  if (t.answeredAfterAll) return { text: 'Not received, but CBP wrote about it. Do not send again yet', look: STATUS_LOOK.UNKNOWN };
  if (closed && unanswered) return { text: 'Sent, not answered', look };
  return { text: STATUS_TEXT[t.status] ?? t.status, look };
}

/** The shared card: transmissions newest first, each with CBP's answer, on a coloured line. */
function CbpActivityCard({
  transmissions,
  pending,
  badges,
  subject,
  closed = false,
  cancelledByCbp = false,
  isf = false,
  payload,
  explainedAbove = false,
  documents = false,
}: {
  transmissions: CbpTransmissionView[];
  pending: boolean;
  badges?: React.ReactNode;
  subject: (t: CbpTransmissionView) => string;
  /** Cancelled: nothing is waited for any more. */
  closed?: boolean;
  /** CBP itself cancelled the entry. */
  cancelledByCbp?: boolean;
  isf?: boolean;
  /** The entry as last sent, to name the line CBP means. */
  payload?: ABIDocumentDraft;
  /** The page already explains the latest rejection in full. */
  explainedAbove?: boolean;
  documents?: boolean;
}) {
  if (transmissions.length === 0) return null;
  const noAnswer = transmissions.some((t) => t.overdue);
  return (
    <section aria-labelledby="cbp-activity-title" className="rounded-xl border border-border/70 bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="cbp-activity-title" className="text-[15px] font-semibold">CBP activity</h2>
        {badges}
        {pending && !noAnswer && (
          <span className={cn(PILL, TINT.info)}>
            <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden /> Waiting for CBP
          </span>
        )}
        {noAnswer && (
          <span className={cn(PILL, TINT.soon)}>
            <AlertTriangle className="h-3 w-3" aria-hidden /> No answer from CBP
          </span>
        )}
      </div>
      <p className="mt-1 text-[13px] text-muted-foreground">Every message sent to CBP and CBP&apos;s answer, newest first.</p>
      <ol className="mt-4">
        {transmissions.map((t, i) => {
          const conditions = datedConditions(t);
          // CBP answers an entry twice: for its release (SX) and for the summary.
          const released = !isf && t.inbound.some((m) => m.parsed?.application === 'SX');
          const { text, look: { icon: Icon, tone } } = outcomeOf(t, closed, cancelledByCbp);
          const last = i === transmissions.length - 1;
          return (
            <li key={t.id} className="relative flex gap-3 pb-5 last:pb-0">
              {!last && <span aria-hidden className="absolute bottom-0 left-[15px] top-9 w-0.5 rounded-full bg-border" />}
              <span className={cn('relative grid h-8 w-8 shrink-0 place-items-center rounded-full', TINT[tone])}>
                <Icon className="h-4 w-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1 pt-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-[13.5px] font-semibold">{subject(t)}</span>
                  <span className={cn(PILL, TINT[tone])}>{text}</span>
                  <span className="ml-auto text-[12px] tabular-nums text-muted-foreground">{fmt(t.respondedAt ?? t.sentAt ?? t.createdAt)}</span>
                </div>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  Filer <span className="font-mono">{t.filerCode}</span>{t.environment !== 'PROD' ? ` · CBP ${t.environment}` : ''}{t.sentAt ? ` · sent ${fmt(t.sentAt)}` : ''}
                </p>
                {t.lastError && t.status !== 'SENT' && <p className="mt-2 text-[12.5px] text-urgent">{t.lastError}</p>}
                {t.overdue && (
                  <div role="alert" className="mt-2 rounded-lg bg-soon-tint p-3 text-[12.5px] text-foreground">
                    <p className="font-semibold text-soon">{released ? 'No answer from CBP about the entry summary yet.' : 'No answer from CBP yet.'}</p>
                    <p className="mt-0.5">
                      {released
                        ? 'CBP answered the cargo release, so it has this entry. Do not send it again.'
                        : `If you file under your own filer code, check with your CBP client representative that our queue is approved for filer code ${t.filerCode}.`}{' '}
                      MyCargoLens support has been alerted.{isf && ' Watch your ISF deadline.'}
                    </p>
                  </div>
                )}
                {conditions.length > 0 && (
                  <ul className="mt-3 space-y-2">
                    {conditions.map((row, k) => (
                      <Condition key={k} row={row} entry={!isf} payload={i === 0 ? payload : undefined} brief={explainedAbove && i === 0 && row.c.blocking && !NOTICES.includes(row.c.source ?? '')} documents={documents} />
                    ))}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function LoadingCard() {
  return (
    <div role="status" aria-label="Loading CBP activity" className="rounded-xl border border-border/70 bg-card p-5 shadow-card">
      <div className="dash-sk h-4 w-28" />
      <div className="dash-sk mt-4 h-12 w-full" />
    </div>
  );
}

/** CBP activity for a native ISF. */
export function CbpTimeline({ filingId }: { filingId: string }) {
  const { data, isLoading } = useQuery<FilingCbpActivity>({
    queryKey: ['filing', filingId, 'cbp'],
    queryFn: () => filingsApi.cbpActivity(filingId),
    // Refresh only while CBP's answer is pending.
    refetchInterval: (q) => (q.state.data?.filing.pendingAction ? 10_000 : false),
  });
  // When CBP's answer lands, refresh the shipment itself (status, lifecycle,
  // actions) and the lists that show it, not just this card (BUG-020).
  const queryClient = useQueryClient();
  const wasPending = useRef(false);
  const pendingNow = !!data?.filing.pendingAction;
  useEffect(() => {
    if (wasPending.current && !pendingNow) {
      queryClient.invalidateQueries({ queryKey: ['filing', filingId] });
      queryClient.invalidateQueries({ queryKey: ['filings'] });
    }
    wasPending.current = pendingNow;
  }, [pendingNow, filingId, queryClient]);
  if (isLoading || !data) return <LoadingCard />;
  const { filing } = data;
  return (
    <CbpActivityCard
      transmissions={data.transmissions}
      pending={!!filing.pendingAction}
      badges={filing.cbpTransactionId && <span className={cn(PILL, 'bg-muted font-mono text-[11.5px] text-foreground')}>ISF {filing.cbpTransactionId}</span>}
      isf
      subject={(t) => `ISF ${ACTION_LABEL[t.action ?? ''] ?? t.action}`}
    />
  );
}

const PART_TEXT: Record<string, string> = { ACCEPTED: 'accepted', REJECTED: 'rejected' };

/** CBP activity for a native entry: the summary (AX) and release (SX) answers. */
export function EntryCbpTimeline({ entryId, payload, explainedAbove, documents }: { entryId: string; payload?: ABIDocumentDraft; explainedAbove?: boolean; documents?: boolean }) {
  const { data, isLoading } = useQuery<EntryCbpActivity>({
    // Under the entry's own key, so whatever refreshes the entry refreshes this too.
    queryKey: ['abi-documents', entryId, 'cbp'],
    queryFn: () => abiDocumentsApi.cbpActivity(entryId),
    refetchInterval: (q) => entryAnswerPoll(q.state.data?.entry),
  });
  // When CBP's answer lands, refresh the entry itself (status, actions).
  const queryClient = useQueryClient();
  const wasPending = useRef(false);
  const pendingNow = entryAnswerPoll(data?.entry) !== false;
  useEffect(() => {
    if (wasPending.current && !pendingNow) {
      queryClient.invalidateQueries({ queryKey: ['abi-documents', entryId] });
    }
    wasPending.current = pendingNow;
  }, [pendingNow, entryId, queryClient]);
  if (isLoading || !data) return <LoadingCard />;
  const { entry } = data;
  return (
    <CbpActivityCard
      transmissions={data.transmissions}
      pending={!!(entry.pendingAction || entry.cargoRelease?.pendingAction)}
      closed={entry.status === 'CANCELLED'}
      cancelledByCbp={entry.status === 'CANCELLED' && (entry.cargoReleaseStatus === 'CANCELLED' || summaryEndedByCbp(entry))}
      payload={payload}
      explainedAbove={explainedAbove}
      documents={documents}
      badges={
        <>
          {replacementRejected(entry) ? (
            <span className={cn(PILL, 'bg-muted text-foreground')}>Summary may be deleted</span>
          ) : entry.entrySummaryStatus && (
            <span className={cn(PILL, 'bg-muted text-foreground')}>Summary {PART_TEXT[entry.entrySummaryStatus] ?? entry.entrySummaryStatus.toLowerCase()}</span>
          )}
          {entry.releaseRequested && entry.cargoReleaseStatus && (
            <span className={cn(PILL, 'bg-muted text-foreground')}>Release {PART_TEXT[entry.cargoReleaseStatus] ?? entry.cargoReleaseStatus.toLowerCase()}</span>
          )}
          {entry.pgaSummary && <AgencyStatusPill summary={entry.pgaSummary} />}
        </>
      }
      subject={(t) => `${t.application === 'SE' ? 'Cargo release' : 'Entry summary'} ${ACTION_LABEL[t.action ?? ''] ?? t.action}`}
    />
  );
}
