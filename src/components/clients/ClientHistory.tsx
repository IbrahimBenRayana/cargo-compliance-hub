/** What there is of a client beside its details: its filings, its documents, and who changed its file. */
import { useEffect, useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { type InbondEntryType, type InbondStatus, bondsApi, documentsApi, importerChecksApi, powersApi, suppliersApi } from '@/api/client';
import { FilterTabs } from '@/components/dashboard/FilterTabs';
import { Pagination } from '@/components/dashboard/Pagination';
import { EntryStatusPill } from '@/components/entries/EntryStatus';
import { Download } from '@/components/icons';
import { StatusPill } from '@/components/shipments/StatusPill';
import { Button } from '@/components/ui/button';
import { INBOND_ENTRY_TYPE_MAP, INBOND_STATUS_MAP } from '@/data/inbondEnums';
import { useClientChanges, useClientDocuments, useClientFilings } from '@/hooks/useClients';
import { cn } from '@/lib/utils';
import type { ClientDocument, ClientFiling, FilingKind, PageOf } from '@/types/client';
import { changeWords, RECORD_WORDS } from './changeWords';
import { StatusPill as Pill } from './RecordParts';
import { can } from './recordForm';

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const moment = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const NOTE = 'text-[12.5px] text-muted-foreground';
const LINK = 'outline-none can-hover:hover:underline focus-visible:underline';

/** One page of a list, and what to say when there is none. `what`: "filings". */
function Listing<T extends { id: string }>({ title, about, what, none, list, page, onPage, filter, children }: {
  title: string; about: string; what: string; none: string; list: UseQueryResult<PageOf<T>>; page: number; onPage: (page: number) => void; filter?: React.ReactNode; children: (rows: T[]) => React.ReactNode;
}) {
  const { data } = list;
  const last = data?.pagination.totalPages ?? 1;
  // The last page can empty while it is open.
  useEffect(() => { if (!list.isPlaceholderData && page > last) onPage(last); }, [list.isPlaceholderData, last, page, onPage]);
  const busy = list.isFetching && list.isPlaceholderData;
  return (
    <section aria-label={title} className="relative mx-auto w-full max-w-[1080px] overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
      <div className="px-4 py-4 sm:px-6">
        <h2 className="text-[14px] font-semibold">{title}</h2>
        <p className={cn('mt-1 max-w-[70ch]', NOTE)}>{about}</p>
      </div>
      {filter && <div className="border-b border-border sm:px-2">{filter}</div>}
      {busy && <div className="dash-progress" role="progressbar" aria-label={`Loading ${what}`} />}
      {!data && list.isError && <p role="alert" className="border-t border-border/60 px-4 py-6 text-[13px] sm:px-6">We could not load the {what}. <button type="button" className="font-medium underline underline-offset-2" onClick={() => list.refetch()}>Try again</button></p>}
      {!data && !list.isError && (
        <div role="status" aria-label={`Loading ${what}`}>
          {Array.from({ length: 5 }, (_, i) => <div key={i} className="border-t border-border/60 px-4 py-4 sm:px-6"><div className="dash-sk h-4 w-56 max-w-full" style={{ '--i': i } as React.CSSProperties} /></div>)}
        </div>
      )}
      {data && list.isError && <p role="alert" className={cn('border-t border-border/60 px-4 py-2 sm:px-6', NOTE)}>Could not refresh. <button type="button" className="text-foreground underline underline-offset-2" onClick={() => list.refetch()}>Retry</button></p>}
      {data && data.data.length === 0 && <p className="border-t border-border/60 px-4 py-6 text-[13px] sm:px-6">{none}</p>}
      {data && data.data.length > 0 && (
        <div className={cn('transition-opacity duration-150', busy && 'opacity-60')}>
          <ul className="divide-y divide-border/60 border-t border-border/60">{children(data.data)}</ul>
          <Pagination page={page} pageCount={last} total={data.pagination.total} pageSize={data.pagination.pageSize} onChange={onPage} label={`Pages of ${what}`} layoutId={`client-${what}-page`} />
        </div>
      )}
    </section>
  );
}
const ROW = 'flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5 px-4 py-3 text-[13px] sm:px-6';

const PATHS: Record<FilingKind, string> = { isf: '/shipments', entry: '/abi-documents', inbond: '/inbond' };
const INBOND_TONES: Partial<Record<InbondStatus, 'done' | 'urgent' | 'info' | 'calm'>> = { AUTHORIZED: 'done', ARRIVED: 'done', EXPORTED: 'done', REJECTED: 'urgent', DRAFT: 'calm', CANCELLED: 'calm' };
function FilingStatus({ filing: { kind, status } }: { filing: ClientFiling }) {
  if (kind === 'isf') return <StatusPill status={status} />;
  if (kind === 'entry') return <EntryStatusPill status={status} />;
  return <Pill tone={INBOND_TONES[status as InbondStatus] ?? 'info'}>{INBOND_STATUS_MAP[status as InbondStatus]?.label ?? status}</Pill>;
}
const kindWords = ({ kind, type }: ClientFiling) => (kind === 'isf' ? type : kind === 'entry' ? `Entry, type ${type}` : `In-bond, ${INBOND_ENTRY_TYPE_MAP[type as InbondEntryType]?.label ?? `type ${type}`}`);

export function ClientFilings({ clientId }: { clientId: string }) {
  const [{ page, kind }, setView] = useState<{ page: number; kind: FilingKind | 'all' }>({ page: 1, kind: 'all' });
  const list = useClientFilings(clientId, page, kind === 'all' ? undefined : kind);
  const [onPage] = useState(() => (next: number) => setView((v) => ({ ...v, page: next })));
  const n = list.data?.counts;
  return (
    <Listing
      title="Filings" what="filings" list={list} page={page} onPage={onPage}
      about="Every ISF and entry under one of this client's importer numbers, and every filing this client was chosen for. On entries where you are the importer, the client you act for counts. An in-bond names no importer, so it is only here when you choose the client on it."
      none={kind === 'all' ? 'No filings yet.' : 'None of this kind.'}
      filter={n && (
        <FilterTabs
          items={[{ key: 'all', label: 'All', count: n.isf + n.entry + n.inbond }, { key: 'isf', label: 'ISF', count: n.isf }, { key: 'entry', label: 'Entries', count: n.entry }, { key: 'inbond', label: 'In-bonds', count: n.inbond }]}
          active={kind} onChange={(next) => setView({ page: 1, kind: next })} layoutId="client-filings-tab"
        />
      )}
    >
      {(rows) => rows.map((f) => (
        <li key={f.id} className={ROW}>
          <div className="min-w-0 flex-1 basis-52">
            <Link to={`${PATHS[f.kind]}/${f.id}`} className={cn('break-all font-medium', f.ref && 'font-mono', LINK)}>{f.ref ?? 'No number yet'}</Link>
            <p className={cn('mt-0.5 break-words', NOTE)}>{kindWords(f)}{f.bill && <>, bill <span className="font-mono">{f.bill}</span></>}</p>
            {f.chosen && <p className="mt-0.5 break-words text-[12.5px]">The client chosen on this filing is <Link to={`/clients/${f.chosen.id}`} className="font-medium underline underline-offset-2">{f.chosen.name}</Link>.</p>}
          </div>
          <div className="flex items-center gap-3">
            <span className={NOTE}>{f.sent ? 'Sent' : 'Started'} {day(f.sent ?? f.created)}</span>
            <FilingStatus filing={f} />
          </div>
        </li>
      ))}
    </Listing>
  );
}

const FILES = { power_of_attorney: powersApi, importer_check: importerChecksApi, bond: bondsApi, supplier: suppliersApi };
const DOCUMENT_TYPES: Record<string, string> = { bol: 'Bill of lading', commercial_invoice: 'Commercial invoice', packing_list: 'Packing list' };
const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export function ClientDocuments({ clientId, role }: { clientId: string; role: string }) {
  const [page, setPage] = useState(1);
  const list = useClientDocuments(clientId, page);
  const onDownload = async (d: ClientDocument) => {
    try {
      const { blob } = await (d.entity === 'filing' ? documentsApi.download(d.recordId, d.id) : FILES[d.entity].file(clientId, d.recordId, d.id));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = d.fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('The file could not be downloaded.');
    }
  };
  return (
    <Listing
      title="Documents" what="documents" none="No documents yet." list={list} page={page} onPage={setPage}
      about={`The files on this client's powers of attorney, importer checks, bonds, suppliers and ISFs.${can(role).canEdit ? ' Add a file on the ISF, or under Details on the power of attorney, check or bond.' : ''}`}
    >
      {(rows) => rows.map((d) => (
        <li key={`${d.id}-${d.recordId}`} className={ROW}>
          <div className="min-w-0 flex-1 basis-52">
            <p className="break-all font-medium">{d.fileName}</p>
            <p className={cn('mt-0.5 break-words', NOTE)}>
              {d.entity === 'filing' ? (
                <>{DOCUMENT_TYPES[d.documentType] ?? 'Document'} on <Link to={`/shipments/${d.recordId}`} className={cn('text-foreground underline underline-offset-2', LINK)}>{d.about ? `ISF ${d.about}` : 'an ISF without a bill number'}</Link></>
              ) : <>{d.documentType === 'poa_revocation' ? 'Revocation letter' : RECORD_WORDS[d.entity]}{d.about && `: ${d.about}`}</>}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className={NOTE}>{day(d.added)}, {sizeOf(d.size)}</span>
            {/* As on the record itself: a viewer sees that the file is there. */}
            {(d.entity === 'filing' || can(role).canEdit) && <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Download ${d.fileName}`} onClick={() => onDownload(d)}><Download aria-hidden /></Button>}
          </div>
        </li>
      ))}
    </Listing>
  );
}

export function ClientChanges({ clientId }: { clientId: string }) {
  const [page, setPage] = useState(1);
  const list = useClientChanges(clientId, page);
  return (
    <Listing title="Changes" what="changes" none="No changes yet." list={list} page={page} onPage={setPage} about="Who changed this client's file, and when. Importer numbers show only their last digits.">
      {(rows) => rows.map((c) => {
        const { title, lines } = changeWords(c);
        return (
          <li key={c.id} className={ROW}>
            <div className="min-w-0 flex-1 basis-52">
              <p className="font-medium">{title}</p>
              {lines.map((line, i) => <p key={i} className={cn('mt-0.5 break-words', NOTE)}>{line}</p>)}
            </div>
            <p className={NOTE}>{c.by ?? 'Unknown user'}, <time dateTime={c.at}>{moment(c.at)}</time></p>
          </li>
        );
      })}
    </Listing>
  );
}
