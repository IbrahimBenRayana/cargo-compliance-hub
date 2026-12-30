import { countdownLabel, urgencyOf, type Urgency } from '@/lib/countdown';
import { cn } from '@/lib/utils';
import { TINT, type Tone } from './tones';

export const BADGE = 'inline-flex rounded-md px-2 py-0.5 text-[12px] font-medium tabular-nums';
const URGENCY_TONE: Record<Urgency, Tone> = { overdue: 'urgent', urgent: 'urgent', soon: 'soon', calm: 'calm' };

/** Time left to an ISF cutoff, coloured by how close it is. "Est." when it comes from the sailing date. */
export function CutoffBadge({ at, basis, now }: { at: string; basis: 'LADING' | 'ETD_ESTIMATE'; now: number }) {
  const level = urgencyOf(new Date(at).getTime() - now);
  const date = new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return (
    <time
      dateTime={at}
      className={cn(BADGE, TINT[URGENCY_TONE[level]])}
      title={basis === 'ETD_ESTIMATE' ? `Estimated from the sailing date: ${date}. Add a lading date to make it exact.` : date}
    >
      {countdownLabel(at, basis, now)}
    </time>
  );
}

const EASTERN = { timeZone: 'America/New_York' } as const;
const easternDay = (at: Date) => at.toLocaleDateString('en-US', { ...EASTERN, month: 'short', day: 'numeric' });

/** The last day for an entry summary. A day and no countdown: it is counted in working days (server: cbp/summaryDue.ts). */
export function SummaryDueBadge({ at, tone, now }: { at: string; tone: Tone; now: number }) {
  const due = new Date(at);
  const day = easternDay(due);
  const text = due.getTime() < now ? `${day}, late` : day === easternDay(new Date(now)) ? 'Today' : day;
  return (
    <time dateTime={at} className={cn(BADGE, TINT[tone])} title={`Summary due by ${due.toLocaleDateString('en-US', { ...EASTERN, month: 'short', day: 'numeric', year: 'numeric' })}`}>
      {text}
    </time>
  );
}
