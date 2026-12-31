/** The next deadline of an in-bond, in words (docs/specs/native-inbond.md, P2-1). */
import { Clock } from '@/components/icons';
import type { InbondDeadline as Deadline } from '@/api/client';
import { cn } from '@/lib/utils';

const TITLE: Record<Deadline['kind'], string> = {
  REPORT: 'Report to CBP', TRANSIT: 'Arrive', EXPORT: 'Export', ENTRY: 'Enter the goods',
};

const WHY: Record<Deadline['kind'], string> = {
  REPORT: 'CBP must hear of it within 2 business days after it happened. Send the event below.',
  TRANSIT: 'Goods must arrive within 30 days, 60 by barge. We count from the day CBP authorized the in-bond. If the goods reached the first U.S. port later than that, you have more time.',
  EXPORT: 'Goods must be exported within 15 days after they arrive at the export port. Without an accepted arrival we count from the day CBP authorized the in-bond.',
  ENTRY: 'Goods need an entry within 15 days after they arrive, or they go to general order. If the entry is made, there is nothing to do.',
};

const shown = (ymd: string) => new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)))
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const tone = (left: number) => (left < 0 ? 'text-red-600 dark:text-red-400' : left <= 3 ? 'text-amber-700 dark:text-amber-400' : 'text-foreground');

export function daysInWords({ kind, left }: Deadline): string {
  const days = `${Math.abs(left)} ${kind === 'REPORT' ? 'working ' : ''}day${Math.abs(left) === 1 ? '' : 's'}`;
  // An entry may have been made without us knowing, so it is never called late.
  if (left < 0) return kind === 'ENTRY' ? 'date passed' : `${days} late`;
  return left === 0 ? 'today' : `${days} left`;
}

/** One line for the list. */
export function DeadlineCell({ deadline }: { deadline?: Deadline | null }) {
  if (!deadline || (deadline.kind === 'ENTRY' && deadline.left < 0)) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="whitespace-nowrap">
      {TITLE[deadline.kind]} by {shown(deadline.due)}
      <span className={cn('block', tone(deadline.left))}>{daysInWords(deadline)}</span>
    </span>
  );
}

export function DeadlineNote({ deadline }: { deadline?: Deadline | null }) {
  if (!deadline) return null;
  return (
    <section aria-label="Next deadline" className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm">
      <Clock className={cn('mt-0.5 h-4 w-4 shrink-0', tone(deadline.left))} aria-hidden />
      <div>
        <p className="font-medium">
          {TITLE[deadline.kind]} by {shown(deadline.due)}: <span className={tone(deadline.left)}>{daysInWords(deadline)}</span>
        </p>
        <p className="text-xs text-muted-foreground">{WHY[deadline.kind]}</p>
      </div>
    </section>
  );
}
