/** Every client of the broker, found by name or importer number. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Building2, Plus, Search } from '@/components/icons';
import { FilterTabs } from '@/components/dashboard/FilterTabs';
import { Pagination } from '@/components/dashboard/Pagination';
import { TINT } from '@/components/dashboard/tones';
import { countryName } from '@/components/shipments/countries';
import { SearchBox } from '@/components/shipments/ShipmentsToolbar';
import { Button } from '@/components/ui/button';
import { SendRulesDialog } from './SendRulesDialog';
import { useClientSearch } from '@/hooks/useClients';
import { cn } from '@/lib/utils';
import type { ClientRow, ClientSearch } from '@/types/client';

const TH = 'px-3 py-2 text-left text-[12px] font-medium text-muted-foreground';

function Notice({ icon: Icon, tone, title, children }: { icon: typeof Search; tone: 'info' | 'urgent' | 'calm'; title: string; children?: React.ReactNode }) {
  return (
    <div className="px-4 py-14 text-center">
      <span className={cn('mx-auto grid h-10 w-10 place-items-center rounded-xl', TINT[tone])}><Icon className="h-5 w-5" aria-hidden /></span>
      <p className="mt-3 text-[13px] font-medium">{title}</p>
      {children}
    </div>
  );
}

const place = (c: ClientRow) => [c.city, c.state, c.country && c.country !== 'US' ? countryName(c.country) : null].filter(Boolean).join(', ');
const NOT_SET = <span className="text-muted-foreground">Not set</span>;

function Number({ client }: { client: ClientRow }) {
  if (!client.number) return NOT_SET;
  return (
    <>
      <span className="font-mono">{client.number}</span>
      {client.numberCount > 1 && <span className="ml-1.5 text-[12px] text-muted-foreground">+{client.numberCount - 1} more</span>}
    </>
  );
}

export function ClientsHome({ canEdit, isAdmin }: { canEdit: boolean; isAdmin: boolean }) {
  const [rulesOpen, setRulesOpen] = useState(false);
  // Not in the address: the search can be an importer number.
  const [view, setView] = useState<ClientSearch>({ search: '', status: 'active', page: 1 });
  const list = useClientSearch(view);
  const { data } = list;
  const pageCount = data?.pagination.totalPages ?? 1;
  useEffect(() => {
    if (!list.isPlaceholderData && view.page > pageCount) setView((v) => ({ ...v, page: pageCount }));
  }, [list.isPlaceholderData, pageCount, view.page]);
  const busy = list.isFetching && list.isPlaceholderData;
  const add = canEdit && (
    <div className="flex flex-wrap justify-center gap-2">
      <Button asChild size="sm" variant="outline"><Link to="/clients/from-filings">Add from past filings</Link></Button>
      <Button asChild size="sm"><Link to="/clients/new"><Plus aria-hidden />New client</Link></Button>
    </div>
  );

  let body: React.ReactNode;
  if (!data) {
    body = list.isError ? (
      <Notice icon={AlertTriangle} tone="urgent" title="We could not load your clients.">
        <Button size="sm" className="mt-4" onClick={() => list.refetch()}>Try again</Button>
      </Notice>
    ) : (
      <div role="status" aria-label="Loading clients">
        {Array.from({ length: 8 }, (_, i) => <div key={i} className="border-t border-border/60 px-4 py-3.5 first:border-t-0"><div className="dash-sk h-4 w-56" style={{ '--i': i } as React.CSSProperties} /></div>)}
      </div>
    );
  } else if (data.data.length > 0) {
    body = (
      <div className={cn('transition-opacity duration-150', busy && 'opacity-60')}>
        <table className="w-full table-fixed text-[13px]">
          <thead className="max-sm:sr-only">
            <tr>
              <th scope="col" className={cn(TH, 'pl-4')}>Client</th>
              <th scope="col" className={cn(TH, 'hidden w-[30%] sm:table-cell lg:w-[24%]')}>Importer number</th>
              <th scope="col" className={cn(TH, 'hidden w-[22%] md:table-cell')}>Location</th>
              <th scope="col" className={cn(TH, 'hidden w-[24%] lg:table-cell')}>Contact</th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((c) => (
              <tr key={c.id} className="group relative border-t border-border/60 transition-colors duration-150 can-hover:hover:bg-muted/40">
                <td className="py-3 pl-4 pr-3">
                  <Link to={`/clients/${c.id}`} className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">{c.name}</Link>
                  <div className="mt-0.5 truncate text-[12px] sm:hidden"><Number client={c} /></div>
                </td>
                <td className="hidden truncate px-3 py-3 sm:table-cell"><Number client={c} /></td>
                <td className="hidden truncate px-3 py-3 md:table-cell">{place(c) || NOT_SET}</td>
                <td className="hidden truncate px-3 py-3 lg:table-cell">
                  {c.contact ? <>{c.contact.name}{(c.contact.email || c.contact.phone) && <span className="text-muted-foreground">, {c.contact.email || c.contact.phone}</span>}</> : NOT_SET}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pagination page={view.page} pageCount={pageCount} total={data.pagination.total} pageSize={data.pagination.pageSize} onChange={(page) => setView((v) => ({ ...v, page }))} label="Client pages" layoutId="clients-page" />
      </div>
    );
  } else if (view.search) {
    const other = view.status === 'active' ? data.counts.archived : data.counts.active;
    body = (
      <Notice icon={Search} tone="calm" title={`No ${view.status} client has this name or number.`}>
        {other > 0 && <p className="mt-1 text-[13px] text-muted-foreground">{other} {view.status === 'active' ? 'archived' : 'active'} {other === 1 ? 'client matches' : 'clients match'}.</p>}
      </Notice>
    );
  } else if (view.status === 'archived') {
    body = <Notice icon={Building2} tone="calm" title="No archived clients." />;
  } else {
    body = (
      <Notice icon={Building2} tone="info" title={data.counts.archived > 0 ? 'No active clients.' : 'No clients yet.'}>
        <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">Keep each importer you file for in one place: importer numbers, contacts and customs details.</p>
        {add && <div className="mt-4">{add}</div>}
      </Notice>
    );
  }

  return (
    <div className="mx-auto flex max-w-[1360px] flex-col gap-5 -mx-2 pb-24 sm:mx-auto sm:pb-12">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.015em]">Clients</h1>
          <p className="text-[13px] text-muted-foreground">
            The importers you file for.
            {list.isRefetchError && <> Could not refresh. <button type="button" onClick={() => list.refetch()} className="text-foreground underline underline-offset-2">Retry</button></>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isAdmin && <Button size="sm" variant="outline" onClick={() => setRulesOpen(true)}>Sending rules</Button>}
          {add}
        </div>
        {rulesOpen && <SendRulesDialog onClose={() => setRulesOpen(false)} />}
      </header>
      <section aria-label="Clients" className="relative min-w-0 overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
        <div className="border-b border-border pt-3">
          <FilterTabs
            items={[{ key: 'active', label: 'Active', count: data?.counts.active ?? 0 }, { key: 'archived', label: 'Archived', count: data?.counts.archived ?? 0 }]}
            active={view.status} onChange={(status) => setView((v) => ({ ...v, status, page: 1 }))} layoutId="clients-tab"
          />
        </div>
        <div className="border-b border-border px-4 py-2.5">
          <SearchBox value={view.search} onChange={(search) => setView((v) => ({ ...v, search, page: 1 }))} label="Search clients" placeholder="Name or importer number" />
        </div>
        {busy && <div className="dash-progress" role="progressbar" aria-label="Loading clients" />}
        {body}
      </section>
    </div>
  );
}
