/** Clients out of past filings: the plain ones are ticked, the others say what a person has to decide. */
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, Building2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useAddPastImporters, usePastImporters } from '@/hooks/useClients';
import { cn } from '@/lib/utils';
import type { PastImporter } from '@/types/client';

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const many = (n: number, one: string, more: string) => (n > 0 ? [`${n.toLocaleString()} ${n === 1 ? one : more}`] : []);
const used = (r: PastImporter) => `${[...many(r.isfs, 'ISF', 'ISFs'), ...many(r.entries, 'entry', 'entries')].join(', ')}, last on ${DAY.format(new Date(r.lastUsed))}`;

function Why({ row }: { row: PastImporter }) {
  const related = row.related && (row.related.id
    ? <Link to={`/clients/${row.related.id}`} className="font-medium text-foreground underline underline-offset-2">{row.related.name}</Link>
    : <span className="font-medium text-foreground">{row.related.name}</span>);
  const same = related && <>This may be the same client as {related} ({row.related?.number}). {row.related?.id ? 'If so, add the number there instead.' : 'If so, add only one, then put the other number on it.'}</>;
  switch (row.reason) {
    case 'NAMES': return <>Your filings use different names for this number: {row.names.join(', ')}. Check which one is right. {same}</>;
    case 'NO_NAME': return <>Your filings have no name for this number. Enter one to add it. {same}</>;
    case 'RELATED': return <>{same}</>;
    case 'UNPROVEN': return <>These filings may have been changed after CBP accepted them. Check the number.</>;
    case 'NO_DASHES': return <>The number has no dashes, so it can be an EIN or a Social Security number. Check it, then add the client by hand.</>;
    default: return <>There is no valid importer number on these filings. Find the right one, then add the client by hand.</>;
  }
}

function Row({ row, name, on, onName, onTick }: { row: PastImporter; name: string; on: boolean; onName: (v: string) => void; onTick: (on: boolean) => void }) {
  const what = name.trim() || 'importer without a name';
  return (
    <li className="flex gap-3 border-t border-border/60 px-4 py-3 first:border-t-0">
      {row.number
        ? <Checkbox className="mt-2.5 rounded-[4px]" checked={on} disabled={!name.trim()} onCheckedChange={(v) => onTick(v === true)} aria-label={`Add ${what}`} />
        : <span className="w-4 shrink-0" />}
      <div className="grid min-w-0 flex-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {row.number
          ? <Input aria-label="Client name" placeholder="Client name" autoComplete="off" maxLength={255} value={name} onChange={(e) => onName(e.target.value)} className="h-9 md:text-[13px]" />
          : <p className="py-2 text-[13px] font-medium">{row.names.join(', ') || 'No name'}</p>}
        <p className="text-[12.5px] text-muted-foreground sm:py-0.5">
          {row.number && <span className="block font-mono text-foreground">{row.number}</span>}
          {used(row)}
        </p>
        {row.reason && <p className="text-[12.5px] text-muted-foreground sm:col-span-2"><Why row={row} />{!row.number && <> <Link to="/clients/new" className="font-medium text-foreground underline underline-offset-2">New client</Link></>}</p>}
      </div>
    </li>
  );
}

export function FromFilings() {
  const navigate = useNavigate();
  const past = usePastImporters();
  const add = useAddPastImporters();
  const [names, setNames] = useState<Record<string, string>>({});
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const { data } = past;
  const rows = useMemo(() => [...(data?.ready ?? []), ...(data?.unclear ?? [])], [data]);
  // With its number: when that changes, what was typed for the old one does not follow.
  const keyOf = (r: PastImporter) => `${r.ref} ${r.number}`;
  const nameOf = (r: PastImporter) => names[keyOf(r)] ?? r.names[0] ?? '';
  const isOn = (r: PastImporter) => !!r.number && !!nameOf(r).trim() && (ticks[keyOf(r)] ?? !r.reason);
  const picked = rows.filter(isOn);
  // One request adds up to 500.
  const now = picked.slice(0, 500);
  const [failed, setFailed] = useState<string | null>(null);

  const onAdd = async () => {
    setFailed(null);
    try {
      const { added, skipped } = await add.mutateAsync(now.map((r) => ({ ref: r.ref, number: r.number!, name: nameOf(r).trim(), reason: r.reason })));
      toast.success(`${added.toLocaleString()} ${added === 1 ? 'client' : 'clients'} added.${skipped > 0 ? ` ${skipped.toLocaleString()} skipped: already in your clients, or changed since.` : ''}`);
      // Stay while there is more to do.
      if (now.length === rows.length && data!.totals.ready + data!.totals.unclear === rows.length) navigate('/clients');
    } catch (err: any) {
      setFailed(err?.body?.error || 'We could not confirm that these were added. Look at the list below and try again: none will be added twice.');
    }
  };

  const list = (title: string, about: string, items: PastImporter[], total: number) => items.length > 0 && (
    <section aria-label={title} className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-[14px] font-semibold">{title} <span className="font-normal text-muted-foreground">{total.toLocaleString()}</span></h2>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">{about}{total > items.length && ` Showing the first ${items.length.toLocaleString()}; the next ones show once these are added.`}</p>
      </div>
      <ul>
        {items.map((r) => (
          <Row key={r.ref} row={r} name={nameOf(r)} on={isOn(r)} onName={(v) => setNames((n) => ({ ...n, [keyOf(r)]: v }))}
            // The name that was ticked is the one that is sent.
            onTick={(on) => { setTicks((t) => ({ ...t, [keyOf(r)]: on })); setNames((n) => ({ ...n, [keyOf(r)]: nameOf(r) })); }} />
        ))}
      </ul>
    </section>
  );
  const button = <Button size="sm" disabled={now.length === 0 || add.isPending || past.isFetching || past.isError} onClick={onAdd}>{add.isPending ? 'Adding…' : now.length === 0 ? 'Add clients' : `Add ${now.length.toLocaleString()} ${now.length === 1 ? 'client' : 'clients'}`}</Button>;

  return (
    <div className="mx-auto flex max-w-[1080px] flex-col gap-5 -mx-2 pb-24 sm:mx-auto sm:pb-12">
      <header>
        <Link to="/clients" className="inline-flex items-center gap-1 text-[13px] text-muted-foreground outline-none can-hover:hover:text-foreground focus-visible:underline"><ArrowLeft className="h-3.5 w-3.5" aria-hidden />Clients</Link>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.015em]">Add clients from past filings</h1>
            <p className="max-w-[70ch] text-[13px] text-muted-foreground">Importers on ISF-10s and entries CBP accepted. Your filings do not change.</p>
          </div>
          {rows.length > 0 && button}
        </div>
      </header>
      {failed && <div role="alert" className="rounded-lg bg-urgent-tint px-4 py-3 text-[13px] text-urgent">{failed}</div>}
      {data && past.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-urgent-tint px-4 py-3 text-[13px] text-urgent">
          We could not read your filings again, so this list may be out of date.
          <Button size="sm" variant="outline" onClick={() => past.refetch()}>Try again</Button>
        </div>
      )}
      {!data ? (
        past.isError ? (
          <div className="px-4 py-14 text-center">
            <AlertTriangle className="mx-auto h-5 w-5 text-urgent" aria-hidden />
            <p className="mt-3 text-[13px] font-medium">We could not read your past filings.</p>
            <Button size="sm" className="mt-4" onClick={() => past.refetch()}>Try again</Button>
          </div>
        ) : (
          <div role="status" aria-label="Reading your past filings" className="rounded-xl border border-border/70 bg-card">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="border-t border-border/60 px-4 py-3.5 first:border-t-0"><div className="dash-sk h-4 w-56" style={{ '--i': i } as React.CSSProperties} /></div>)}
          </div>
        )
      ) : (
        <fieldset disabled={add.isPending} className={cn('flex min-w-0 flex-col gap-5', add.isPending && 'opacity-60')}>
          {list('Ready to add', 'Untick any you do not want.', data.ready, data.totals.ready)}
          {list('Check first', 'Tick the ones that are right.', data.unclear, data.totals.unclear)}
          {rows.length === 0 && (
            <div className="px-4 py-14 text-center">
              <Building2 className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden />
              <p className="mt-3 text-[13px] font-medium">Nothing to add.</p>
              <p className="mt-1 text-[13px] text-muted-foreground">{data.leftOut > 0 ? 'Every other importer on your accepted filings is in your clients.' : 'Every importer on your accepted filings is in your clients, or there are none yet.'}</p>
            </div>
          )}
          {data.leftOut > 0 && <p className="text-[12.5px] text-muted-foreground">{data.leftOut.toLocaleString()} {data.leftOut === 1 ? 'filing' : 'filings'} left out because your own company is the importer.</p>}
        </fieldset>
      )}
      {rows.length > 8 && <div>{button}</div>}
    </div>
  );
}
