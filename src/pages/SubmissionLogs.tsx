/**
 * Submission logs: every message sent to CBP for this account's filings, with
 * CBP's answer, and each lookup it ran. Newest first, in one list. Status checks run in
 * the background by the thousand, so they are left out unless asked for.
 */
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { submissionLogsApi } from '@/api/client';
import { Pagination } from '@/components/dashboard/Pagination';
import { FILL, TINT, type Tone } from '@/components/dashboard/tones';
import { ChevronDown } from '@/components/icons';
import { stamp } from '@/components/shipment-detail/summary';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { ApiSubmissionLog } from '@/types/shipment';

const PAGE_SIZE = 25;
const PAGE = 'mx-auto flex max-w-[1360px] flex-col gap-5 -mx-2 sm:mx-auto pb-24 sm:pb-12';
const PANEL = 'overflow-hidden rounded-xl border border-border/70 bg-card shadow-card';
const TH = 'px-4 py-2.5 text-left text-[12px] font-medium text-muted-foreground';

/** A native message to CBP (server: services/cbp/transmissionLog.ts). */
interface CbpRow {
  what: string;
  reference: string | null;
  href: string | null;
  filerCode: string;
  environment: string;
  status: string;
  documentState?: string | null;
  overdue: boolean;
  tookMs: number | null;
  problem: string | null;
  answers: Array<{
    id: string; receivedAt: string; verdict: string | null; narrative: string | null;
    conditions: Array<{ code: string; narrative: string; explanation: string | null; blocking: boolean }>;
  }>;
}
/** Either a message to CBP (`cbp` is set) or an older kind of call. */
type LogRow = Pick<ApiSubmissionLog, 'id' | 'createdAt'> & Partial<ApiSubmissionLog> & { cbp?: CbpRow };

/** What an older call was for, in the app's words. */
const WHAT: Array<[RegExp, string]> = [
  [/^\/api\/abi\/send/, 'Entry sent'],
  [/^\/api\/abi\/documents/, 'Entry prepared'],
  [/^\/api\/send/, 'ISF sent'],
  [/^\/api\/documents/, 'ISF prepared'],
  [/^\/api\/duty-calculation-tool-ai/, 'Duty calculation, classified by AI'],
  [/^\/api\/duty-calculation-tool/, 'Duty calculation'],
  [/^\/api\/manifest-query$/i, 'Manifest query'],
  [/^\/api\/ManifestQueryByID/i, 'Manifest query answer'],
  [/^\/api\/(document-status|messages)/, 'Status check'],
];
const STATUS_CHECK = 'Status check';
function whatOf(log: ApiSubmissionLog): string {
  if (log.method === 'GET' && !/duty|manifest/i.test(log.url)) return STATUS_CHECK;
  return WHAT.find(([re]) => re.test(log.url))?.[1] ?? 'Other request';
}

const CBP_RESULT: Record<string, { tone: Tone; word: string }> = {
  QUEUED: { tone: 'calm', word: 'Preparing' },
  SENT: { tone: 'info', word: 'Sent, waiting for CBP' },
  ACCEPTED: { tone: 'done', word: 'Accepted by CBP' },
  REJECTED: { tone: 'urgent', word: 'Rejected by CBP' },
  CONDITIONAL: { tone: 'info', word: 'CBP responded' },
  FAILED: { tone: 'urgent', word: 'Not sent' },
  UNKNOWN: { tone: 'soon', word: 'Outcome unknown' },
};
/** Of a document, once CBP answered its send. Received is never "accepted". */
const DOCUMENT_RESULT: Record<string, { tone: Tone; word: string }> = {
  RECEIVED: { tone: 'info', word: 'Received by CBP' },
  UNDER_REVIEW: { tone: 'info', word: 'CBP is reviewing it' },
  ACCEPTED: { tone: 'done', word: 'Accepted by CBP' },
  REJECTED: { tone: 'urgent', word: 'Rejected by CBP' },
  REFUSED: { tone: 'urgent', word: 'Refused by CBP' },
};
const cbpResultOf = (row: CbpRow) =>
  row.documentState && ['ACCEPTED', 'REJECTED'].includes(row.status) ? DOCUMENT_RESULT[row.documentState] ?? { tone: 'info' as const, word: 'CBP responded' }
  : row.overdue ? { tone: 'soon' as const, word: 'No answer from CBP' } : CBP_RESULT[row.status] ?? { tone: 'calm' as const, word: 'Recorded' };

/** 640 ms, 12 s, 3 min, 2 h: as exact as it is useful. */
function took(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return ms > 0 ? `${ms} ms` : '';
  if (ms < 90_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 90 * 60_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

function resultOf(log: ApiSubmissionLog): { tone: Tone; word: string } {
  if (log.errorMessage) return { tone: 'urgent', word: log.responseStatus ? `Failed ${log.responseStatus}` : 'Failed' };
  if (!log.responseStatus) return { tone: 'soon', word: 'No answer' };
  return log.responseStatus < 400 ? { tone: 'done', word: `OK ${log.responseStatus}` } : { tone: 'urgent', word: `Failed ${log.responseStatus}` };
}

const pretty = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

function Payload({ label, children }: { label: string; children: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[12px] text-muted-foreground">{label}</p>
      <pre className="mt-1 max-h-72 overflow-auto rounded-lg border border-border/70 bg-card p-3 font-mono text-[12px] leading-5">{children}</pre>
    </div>
  );
}

function CbpAnswers({ row }: { row: CbpRow }) {
  return (
    <div className="mt-1 space-y-3 text-[13px]">
      {row.environment !== 'PROD' && <p className="text-[12px] text-muted-foreground">Sent to the CBP test system.</p>}
      {row.problem && <p>{row.problem}</p>}
      {row.answers.length === 0 && !row.problem && <p className="text-muted-foreground">CBP has not answered yet.</p>}
      {row.answers.map((a) => (
        <div key={a.id}>
          <p className="text-[12px] text-muted-foreground">CBP, {stamp(a.receivedAt)}</p>
          {a.narrative && <p className="mt-0.5 font-medium">{a.narrative}</p>}
          {a.conditions.length > 0 && (
            <ul className="mt-1 space-y-1.5">
              {a.conditions.map((c, i) => (
                <li key={`${c.code}-${i}`}>
                  <span className="mr-2 font-mono text-[12px] text-muted-foreground">{c.code}</span>
                  <span className={cn('font-medium', c.blocking && 'text-urgent')}>{c.narrative}</span>
                  {c.explanation && <span className="block text-[12.5px] text-muted-foreground">{c.explanation}</span>}
                </li>
              ))}
            </ul>
          )}
          {!a.narrative && a.conditions.length === 0 && <p className="mt-0.5">Answer received, with no further detail.</p>}
        </div>
      ))}
    </div>
  );
}

const REF = 'font-mono underline-offset-2 outline-none focus-visible:underline can-hover:hover:underline';

function Row({ log, open, onToggle }: { log: LogRow; open: boolean; onToggle: () => void }) {
  const { cbp } = log;
  const call = cbp ? null : (log as ApiSubmissionLog);
  const result = cbp ? cbpResultOf(cbp) : resultOf(call!);
  const what = cbp ? cbp.what : whatOf(call!);
  const by = [call?.user?.firstName, call?.user?.lastName].filter(Boolean).join(' ');
  return (
    <Fragment>
      <tr className={cn('transition-colors duration-150', open ? 'bg-muted/50' : 'can-hover:hover:bg-muted/40')}>
        <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
          <time dateTime={log.createdAt}>{stamp(log.createdAt)}</time>
        </td>
        <td className="px-4 py-2.5">
          <button
            type="button" onClick={onToggle} aria-expanded={open}
            className="flex items-center gap-1.5 rounded-md text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150', !open && '-rotate-90')} aria-hidden />
            {what}
          </button>
        </td>
        <td className="px-4 py-2.5">
          {cbp ? (
            cbp.href
              ? <Link to={cbp.href} className={REF}>{cbp.reference ?? 'Open'}</Link>
              : cbp.reference && <span className="font-mono">{cbp.reference}</span>
          ) : log.filing && (
            <Link to={`/shipments/${log.filing.id}`} className={REF}>{log.filing.masterBol || 'Open'}</Link>
          )}
        </td>
        <td className="px-4 py-2.5 font-mono text-muted-foreground max-md:hidden">{cbp?.filerCode}</td>
        <td className="px-4 py-2.5">
          <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[12px] font-medium tabular-nums', TINT[result.tone])}>
            <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', FILL[result.tone])} />{result.word}
          </span>
        </td>
        <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-muted-foreground max-sm:hidden">{took(cbp ? cbp.tookMs : log.latencyMs)}</td>
      </tr>
      {open && (
        <tr className="bg-muted/50">
          <td colSpan={6} className="px-4 pb-4 pt-1">
            {cbp ? <CbpAnswers row={cbp} /> : (
              <>
                {by && <p className="text-[12px] text-muted-foreground">Run by {by}</p>}
                <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
                  <Payload label="Sent">{log.requestPayload ? pretty(log.requestPayload) : 'Nothing was sent with this call.'}</Payload>
                  <Payload label="Came back">{log.responseBody ? pretty(log.responseBody) : log.errorMessage || 'No answer was recorded.'}</Payload>
                </div>
              </>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export default function SubmissionLogs() {
  const [openId, setOpenId] = useState<string | null>(null);
  const [sendsOnly, setSendsOnly] = useState(true);
  const [page, setPage] = useState(1);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['submissionLogs', { sendsOnly, page }],
    queryFn: () => submissionLogsApi.list({ limit: PAGE_SIZE, page, sends: sendsOnly ? '1' : undefined }),
    placeholderData: keepPreviousData,
  });
  const logs = (data?.data ?? []) as LogRow[];
  const total = data?.pagination?.total ?? 0;

  const show = (sends: boolean) => { setSendsOnly(sends); setPage(1); setOpenId(null); };

  return (
    <div className={PAGE}>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.015em]">Submission logs</h1>
          <p className="text-[13px] text-muted-foreground">Every message sent to CBP for your filings and CBP's answer, plus the lookups you ran. Newest first.</p>
        </div>
        <div role="radiogroup" aria-label="Which calls to show" className="flex rounded-lg bg-muted p-0.5">
          {([[true, 'Sends and lookups'], [false, 'Include status checks']] as const).map(([value, label]) => (
            <button
              key={label} type="button" role="radio" aria-checked={sendsOnly === value} onClick={() => show(value)}
              className={cn(
                'whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring',
                sendsOnly === value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground can-hover:hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <section aria-label="Log" className={PANEL}>
        {isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : isError ? (
          <p role="alert" className="px-5 py-8 text-center text-[13px] text-muted-foreground">
            The logs could not load. <button type="button" onClick={() => refetch()} className="text-foreground underline underline-offset-2">Retry</button>
          </p>
        ) : logs.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-[14px] font-medium">Nothing logged yet.</p>
            <p className="mt-1 text-[13px] text-muted-foreground">Each filing you send to CBP and each lookup you run is recorded here with its answer.</p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-border/70">
                    <th scope="col" className={TH}>When</th>
                    <th scope="col" className={TH}>What</th>
                    <th scope="col" className={TH}>Filing</th>
                    <th scope="col" className={cn(TH, 'max-md:hidden')}>Filer code</th>
                    <th scope="col" className={TH}>Result</th>
                    <th scope="col" className={cn(TH, 'text-right max-sm:hidden')}>Answered in</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {logs.map((log) => (
                    <Row key={log.id} log={log} open={openId === log.id} onToggle={() => setOpenId(openId === log.id ? null : log.id)} />
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={page} pageCount={Math.max(1, Math.ceil(total / PAGE_SIZE))} total={total} pageSize={PAGE_SIZE}
              onChange={(p) => { setPage(p); setOpenId(null); }} label="Log pages" layoutId="logs-page"
            />
          </>
        )}
      </section>
    </div>
  );
}
