/** Who did what in the company, with filters and a file to take along. */
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { historyApi } from '@/api/client';
import { AuditPack } from '@/components/audit-pack/AuditPack';
import { HistoryRow } from '@/components/history/HistoryRow';
import { Download, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCompanyHistory, useHistoryPeople } from '@/hooks/useHistory';
import { historyCsv } from '@/lib/historyWords';
import { cn } from '@/lib/utils';
import type { HistoryFilter, HistoryLine, HistoryTopic } from '@/types/history';

const TOPICS: Array<[HistoryTopic, string]> = [['FILINGS', 'Filings'], ['APPROVALS', 'Approvals'], ['DOCUMENTS', 'Documents'], ['CLIENTS', 'Clients'], ['TEAM', 'Team and sign-in'], ['SETTINGS', 'Company and settings']];
const NOTE = 'text-[12.5px] text-muted-foreground';
const SELECT = 'h-9 w-full rounded-md border border-input bg-background px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring';
const PER_READ = 500;
const MOST = 10_000;

/** The start of that day here, `add` days later. Empty while it is being typed. */
function moment(day: string, add = 0): string | undefined {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y, m - 1, d + add);
  return day && y > 1999 && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined;
}

/** One read after the other, each of what is older than the last. */
async function readAll(filter: HistoryFilter): Promise<HistoryLine[] | null> {
  const lines: HistoryLine[] = [];
  let before: number | undefined;
  do {
    const read = await historyApi.company({ ...filter, size: PER_READ, before });
    if ((read.total ?? 0) > MOST) return null;
    lines.push(...read.data);
    before = read.next ?? undefined;
  } while (before !== undefined);
  return lines;
}

export function ActivitySettings({ seesAll }: { seesAll: boolean }) {
  //  `turned`: where each older page begins.
  const [{ person, topic, first, last, turned }, setView] = useState({ person: '', topic: '', first: '', last: '', turned: [] as number[] });
  const [saving, setSaving] = useState(false);
  const id = useId();
  const filter: HistoryFilter = { person: person || undefined, topic: (topic || undefined) as HistoryTopic | undefined, from: moment(first), until: moment(last, 1) };
  const { data, isError, isPlaceholderData, refetch } = useCompanyHistory(filter, turned[turned.length - 1]);
  const { data: people } = useHistoryPeople(seesAll);
  const choose = (change: Partial<{ person: string; topic: string; first: string; last: string }>) => setView((v) => ({ ...v, ...change, turned: [] }));
  const filtered = !!(person || topic || first || last);

  const download = async () => {
    setSaving(true);
    try {
      const lines = await readAll(filter);
      if (!lines) { toast.error(`This is more than ${MOST.toLocaleString()} actions. Choose a shorter period and download it in parts.`); return; }
      const url = URL.createObjectURL(new Blob([historyCsv(lines)], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `activity-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('The file could not be made. Try again in a moment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Activity" className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5">
        <div className="min-w-0 flex-1 basis-56">
          <h2 className="text-[14px] font-semibold">Activity</h2>
          <p className="max-w-[60ch] text-[13px] text-muted-foreground">{seesAll ? 'Who did what in your company, newest first.' : 'What you did, newest first. Owners and admins see everyone.'} Lines cannot be changed or removed.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <AuditPack of={{}} />
        <Button variant="outline" size="sm" onClick={download} disabled={saving || !data || (turned.length === 0 && data.data.length === 0)}>
          {saving ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Download aria-hidden />}Download CSV
        </Button>
        </div>
      </div>
      <div className={cn('grid grid-cols-2 gap-3 border-t border-border/70 px-5 py-3.5', seesAll ? 'xl:grid-cols-4' : 'xl:grid-cols-3')}>
        {seesAll && (
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-person`}>Person</Label>
            <select id={`${id}-person`} className={SELECT} value={person} onChange={(e) => choose({ person: e.target.value })}>
              <option value="">Everyone</option>
              {people?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-topic`}>Kind</Label>
          <select id={`${id}-topic`} className={SELECT} value={topic} onChange={(e) => choose({ topic: e.target.value })}>
            <option value="">Everything</option>
            {TOPICS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        <div className="space-y-1.5"><Label htmlFor={`${id}-first`}>From</Label><Input id={`${id}-first`} type="date" value={first} max={last || undefined} onChange={(e) => choose({ first: e.target.value })} /></div>
        <div className="space-y-1.5"><Label htmlFor={`${id}-last`}>To</Label><Input id={`${id}-last`} type="date" value={last} min={first || undefined} onChange={(e) => choose({ last: e.target.value })} /></div>
      </div>
      <div className="border-t border-border/70 text-[13px]">
        {isError && <p role="alert" className="px-5 py-4">We could not load this. <button type="button" className="font-medium underline underline-offset-2" onClick={() => refetch()}>Try again</button></p>}
        {!data && !isError && <p role="status" className={cn('px-5 py-6', NOTE)}>Loading…</p>}
        {data?.data.length === 0 && <p className="px-5 py-8 text-center text-muted-foreground">{filtered ? 'Nothing matches these filters.' : 'Nothing recorded yet.'}</p>}
        {data && data.data.length > 0 && <ol className={cn('divide-y divide-border/60', isPlaceholderData && 'opacity-60')}>{data.data.map((line) => <HistoryRow key={line.id} line={line} />)}</ol>}
        {data && (turned.length > 0 || data.next !== null) && (
          <nav aria-label="Pages of activity" className="flex items-center justify-between gap-3 border-t border-border/60 px-5 py-3">
            <p className={NOTE}>{turned.length > 0 ? `Page ${turned.length + 1}` : data.total !== null && `${data.total > MOST ? `More than ${MOST.toLocaleString()}` : data.total.toLocaleString()} actions`}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={turned.length === 0 || isPlaceholderData} onClick={() => setView((v) => ({ ...v, turned: v.turned.slice(0, -1) }))}>Newer</Button>
              <Button variant="outline" size="sm" disabled={data.next === null || isPlaceholderData} onClick={() => setView((v) => ({ ...v, turned: [...v.turned, data.next!] }))}>Older</Button>
            </div>
          </nav>
        )}
      </div>
    </section>
  );
}
