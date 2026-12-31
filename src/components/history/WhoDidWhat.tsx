/** On the page of a filing: who did what to it, newest first. Read when it is opened. */
import { useId, useState } from 'react';
import { ChevronDown } from '@/components/icons';
import { Pagination } from '@/components/dashboard/Pagination';
import { useFilingHistory } from '@/hooks/useHistory';
import { cn } from '@/lib/utils';
import type { HistoryKind } from '@/types/history';
import { HistoryRow } from './HistoryRow';

const NOTE = 'text-[12.5px] text-muted-foreground';

export function WhoDidWhat({ kind, id, rev, className }: { kind: HistoryKind; id: string; rev?: unknown; className?: string }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const body = useId();
  const { data, isError, isPlaceholderData, refetch } = useFilingHistory(kind, id, page, rev, open);
  const last = data?.pagination.totalPages ?? 1;
  return (
    <section aria-label="Who did what" className={cn('overflow-hidden rounded-xl border border-border/70 bg-card shadow-card', className)}>
      <h2>
        <button type="button" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left text-[15px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          Who did what
          <ChevronDown aria-hidden className={cn('h-4 w-4 text-muted-foreground transition-transform duration-150', open && 'rotate-180')} />
        </button>
      </h2>
      <div id={body} hidden={!open} className="border-t border-border/70 text-[13px]">
        {isError && <p role="alert" className="px-5 py-4">We could not load this. <button type="button" className="font-medium underline underline-offset-2" onClick={() => refetch()}>Try again</button></p>}
        {!data && !isError && <p role="status" className={cn('px-5 py-4', NOTE)}>Loading…</p>}
        {data && data.data.length === 0 && <p className="px-5 py-4">Nothing is recorded yet.</p>}
        {data && data.data.length > 0 && (
          <ol className={cn('divide-y divide-border/60', isPlaceholderData && 'opacity-60')}>
            {data.data.map((line) => <HistoryRow key={line.id} line={line} />)}
          </ol>
        )}
        {data && !data.whole && page === last && <p className={cn('border-t border-border/60 px-5 py-3', NOTE)}>This filing is older than the full history, so earlier changes can be missing here.</p>}
        {data && last > 1 && <Pagination page={page} pageCount={last} total={data.pagination.total} pageSize={data.pagination.pageSize} onChange={setPage} label="Pages of who did what" layoutId="who-did-what-page" />}
      </div>
    </section>
  );
}
