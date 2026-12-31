/** The papers of a filing, until when they must be kept, and what was replaced. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { documentsApi } from '@/api/client';
import { AuditPack } from '@/components/audit-pack/AuditPack';
import { can } from '@/components/clients/recordForm';
import { ArrowDownToLine, Upload } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { useDocuments } from '@/hooks/useDocuments';
import { formatDay } from '@/lib/calendarDay';
import { saveFile } from '@/lib/saveFile';
import { cn } from '@/lib/utils';
import type { FilingDocument } from '@/types/documents';
import type { HistoryKind } from '@/types/history';
import { AddDocuments, RemoveDocument, ReplaceDocument } from './DocumentDialogs';
import { KEPT_FROM, sizeOf, typeWords } from './documentWords';

const NOTE = 'text-[12.5px] text-muted-foreground';
const LINK = 'font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring';
type Open = { what: 'add' } | { what: 'remove' | 'replace'; document: FilingDocument };

const addedOn = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const nameOf = (u: FilingDocument['uploadedBy']) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email : null);

function Row({ document: d, action }: { document: FilingDocument; action?: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const onDownload = async () => {
    setBusy(true);
    try {
      saveFile((await documentsApi.file(d.on.kind, d.on.id, d.id)).blob, d.fileName);
    } catch (err: any) {
      toast.error(err?.body?.error || 'The file could not be downloaded.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <div className="min-w-0 flex-1 basis-52">
        <p className="text-[13px] font-medium [overflow-wrap:anywhere]">{d.fileName}</p>
        <p className={cn('mt-0.5 break-words', NOTE)}>{[typeWords(d.documentType), sizeOf(d.fileSizeBytes), nameOf(d.uploadedBy), addedOn(d.createdAt)].filter(Boolean).join(', ')}</p>
        {d.replaced && <p className="mt-0.5 break-words text-[12.5px]">Replaced {addedOn(d.replaced.at)}: {d.replaced.reason}</p>}
      </div>
      <div className="flex items-center gap-1">
        {action}
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={busy} aria-label={`Download ${d.fileName}`} onClick={onDownload}><ArrowDownToLine aria-hidden /></Button>
      </div>
    </li>
  );
}

export function FilingDocuments({ kind, id, rev, className }: { kind: HistoryKind; id: string; rev?: unknown; className?: string }) {
  const { data, isError, refetch } = useDocuments(kind, id, rev);
  const { data: user } = useCurrentUser();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const { canEdit } = can(user?.role ?? 'viewer');
  const all = data?.data ?? [];
  const current = all.filter((d) => !d.replaced);
  const own = current.filter((d) => d.on.id === id);
  const fromIsf = current.filter((d) => d.on.id !== id);
  const replaced = all.filter((d) => d.replaced);
  return (
    <section aria-label="Documents" className={cn('rounded-xl border border-border/70 bg-card px-5 py-4 shadow-card', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">Documents</h2>
        {data && <div className="flex flex-wrap gap-2"><AuditPack of={{ kind, id }} />{canEdit && <Button type="button" size="sm" variant="outline" onClick={() => setOpen({ what: 'add' })}><Upload aria-hidden />Add documents</Button>}</div>}
      </div>
      {data?.keepUntil && <p className={cn('mt-0.5', NOTE)}>Keep them until at least {formatDay(data.keepUntil.on)}, five years from {KEPT_FROM[data.keepUntil.from]}.</p>}
      {isError && !data && <p role="alert" className="mt-3 text-[13px]">We could not load the documents. <button type="button" className={LINK} onClick={() => refetch()}>Try again</button></p>}
      {!data && !isError && <div className="mt-3 h-10 animate-pulse rounded-md bg-muted motion-reduce:animate-none" role="status" aria-label="Loading documents" />}
      {data && current.length === 0 && <p className="mt-3 text-[13px] text-muted-foreground">{all.length === 0 ? 'No documents yet.' : 'Every document here was replaced.'}</p>}
      {own.length > 0 && (
        <ul className="mt-1 divide-y divide-border/60">
          {own.map((d) => (
            <Row key={d.id} document={d} action={canEdit && (
              <Button type="button" variant="ghost" size="sm" className="-ml-2 h-8 px-2 sm:ml-0" aria-label={data!.sent ? `Mark ${d.fileName} as replaced` : `Remove ${d.fileName}`} onClick={() => setOpen({ what: data!.sent ? 'replace' : 'remove', document: d })}>
                {data!.sent ? 'Mark as replaced' : 'Remove'}
              </Button>
            )} />
          ))}
        </ul>
      )}
      {fromIsf.length > 0 && (
        <div className="mt-2 border-t border-border/60 pt-3">
          <h3 className="text-[13px] font-medium">On the <Link to={`/shipments/${fromIsf[0].on.id}`} className={LINK}>ISF of this entry</Link></h3>
          <ul className="divide-y divide-border/60">{fromIsf.map((d) => <Row key={d.id} document={d} />)}</ul>
        </div>
      )}
      {replaced.length > 0 && (
        <details className="mt-2 border-t border-border/60 pt-3">
          <summary className="cursor-pointer text-[13px] font-medium">{replaced.length} replaced</summary>
          <ul className="divide-y divide-border/60">{replaced.map((d) => <Row key={d.id} document={d} />)}</ul>
        </details>
      )}
      {open?.what === 'add' && <AddDocuments kind={kind} id={id} onClose={close} />}
      {open?.what === 'remove' && <RemoveDocument kind={kind} id={id} document={open.document} onClose={close} />}
      {open?.what === 'replace' && <ReplaceDocument kind={kind} id={id} document={open.document} onClose={close} />}
    </section>
  );
}
