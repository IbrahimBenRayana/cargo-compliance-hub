/** The papers of a filing, until when they must be kept, and what was replaced. */
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { documentsApi } from '@/api/client';
import { AuditPack } from '@/components/audit-pack/AuditPack';
import { can } from '@/components/clients/recordForm';
import { ArrowDownToLine, Upload } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { useDocuments } from '@/hooks/useDocuments';
import { useDocumentsToCbp } from '@/hooks/useDocumentsToCbp';
import { formatDay } from '@/lib/calendarDay';
import { sentWords } from '@/lib/disWords';
import { saveFile } from '@/lib/saveFile';
import { cn } from '@/lib/utils';
import type { FilingDocument } from '@/types/documents';
import type { CbpRequest, SentDocument } from '@/types/documentsToCbp';
import type { HistoryKind } from '@/types/history';
import { AddDocuments, RemoveDocument, ReplaceDocument } from './DocumentDialogs';
import { addedOn, goesToCbp, KEPT_FROM, requestWords, sizeOf, typeWords } from './documentWords';
import { PickDocument, SendToCbp } from './SendToCbp';

const NOTE = 'text-[12.5px] text-muted-foreground';
const LINK = 'font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring';
type Open = { what: 'add' } | { what: 'remove' | 'replace'; document: FilingDocument } | { what: 'send'; document: FilingDocument; answers?: CbpRequest } | { what: 'pick'; answers: CbpRequest };

const nameOf = (u: FilingDocument['uploadedBy']) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email : null);

/** What became of it at CBP, one line for each time it was sent. */
function AtCbp({ sent }: { sent: SentDocument[] }) {
  return (
    <ul>
      {sent.map((s) => (
        <li key={s.id} className={cn('mt-0.5 break-words text-[12.5px]', ['REFUSED', 'REJECTED'].includes(s.state) && 'text-urgent')}>
          <span className="font-medium">To CBP as {s.labelName.charAt(0).toLowerCase() + s.labelName.slice(1)}, {addedOn(s.createdAt)}:</span> {sentWords(s)}.{s.state === 'REJECTED' && ' Send a better copy.'}{s.correction && (s.correction === 'NEXT' ? ' Your next correction of this entry tells CBP about it.' : ' A correction you sent names it.')}{s.otherNumber && ` It went under entry number ${s.otherNumber}, not the one the entry has now.`}
        </li>
      ))}
    </ul>
  );
}

const ANSWER: Record<CbpRequest['state'], string> = { OPEN: 'Not answered yet', WAITING: 'Document sent, waiting for CBP', ANSWERED: 'CBP received a document for it' };

/** What CBP asked for, with the button that answers it. */
function Requests({ requests, onAnswer }: { requests: CbpRequest[]; onAnswer?: (r: CbpRequest) => void }) {
  return (
    <div className="mt-3 border-y border-border/60 pt-3">
      <h3 className="text-[13px] font-medium">CBP asked for</h3>
      <ul className="divide-y divide-border/60">
        {requests.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
            <div className="min-w-0 flex-1 basis-52">
              <p className="break-words text-[13px] first-letter:uppercase">{requestWords(r)}</p>
              <p className={cn('mt-0.5 text-[12.5px]', r.state === 'OPEN' ? 'font-medium text-soon' : 'text-muted-foreground')}>{ANSWER[r.state]}</p>
            </div>
            {onAnswer && <Button type="button" size="sm" variant="outline" className="h-8" aria-label={`${r.state === 'OPEN' ? 'Send documents' : 'Send another'}: ${requestWords(r)}`} onClick={() => onAnswer(r)}>{r.state === 'OPEN' ? 'Send documents' : 'Send another'}</Button>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ document: d, sent = [], action }: { document: FilingDocument; sent?: SentDocument[]; action?: React.ReactNode }) {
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
        {sent.length > 0 && <AtCbp sent={sent} />}
        {d.replaced && <p className="mt-0.5 break-words text-[12.5px]">Replaced {addedOn(d.replaced.at)}: {d.replaced.reason}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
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
  // On the entry only: that is what CBP ties a document to.
  const { data: cbp } = useDocumentsToCbp(id, kind === 'abi_document' && !!user?.features?.documentsToCbp, rev);
  const sentOf = (d: FilingDocument) => cbp?.sent.filter((s) => s.documentId === d.id) ?? [];
  const sendButton = (d: FilingDocument) => canEdit && cbp && !cbp.cannotSend && goesToCbp(d) && (
    <Button type="button" variant="outline" size="sm" className="h-8" aria-label={`Send ${d.fileName} to CBP`} onClick={() => setOpen({ what: 'send', document: d })}>Send to CBP</Button>
  );
  const stays = (d: FilingDocument) => data!.sent || d.atCbp;
  const all = data?.data ?? [];
  const current = all.filter((d) => !d.replaced);
  const own = current.filter((d) => d.on.id === id);
  const fromIsf = current.filter((d) => d.on.id !== id);
  const replaced = all.filter((d) => d.replaced);
  // After a restore the file can be missing while CBP has it.
  const withoutFile = data ? cbp?.sent.filter((s) => !(s.sendStatus === 'NOT_RECEIVED' && !s.answered) && !all.some((d) => d.id === s.documentId)) ?? [] : [];
  const sendable = current.filter(goesToCbp);
  const onAnswer = (r: CbpRequest) => {
    if (sendable.length === 0) toast.info('Add the document here first, as a PDF, JPG or PNG. Then send it.');
    else setOpen(sendable.length === 1 ? { what: 'send', document: sendable[0], answers: r } : { what: 'pick', answers: r });
  };
  // From a notice of CBP, to where it is answered.
  const { hash, key } = useLocation();
  const section = useRef<HTMLElement>(null);
  const ready = !!data;
  useEffect(() => {
    if (!ready || hash !== '#documents') return;
    section.current?.scrollIntoView({ block: 'start' });
    section.current?.focus({ preventScroll: true });
  }, [ready, hash, key]);
  return (
    <section ref={section} id="documents" tabIndex={-1} aria-label="Documents" className={cn('outline-none scroll-mt-20 rounded-xl border border-border/70 bg-card px-5 py-4 shadow-card', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">Documents</h2>
        {data && <div className="flex flex-wrap gap-2"><AuditPack of={{ kind, id }} />{canEdit && <Button type="button" size="sm" variant="outline" onClick={() => setOpen({ what: 'add' })}><Upload aria-hidden />Add documents</Button>}</div>}
      </div>
      {data?.keepUntil && <p className={cn('mt-0.5', NOTE)}>Keep them until at least {formatDay(data.keepUntil.on)}, five years from {KEPT_FROM[data.keepUntil.from]}.</p>}
      {cbp?.cannotSend && current.length > 0 && <p className={cn('mt-0.5', NOTE)}>{cbp.cannotSend}</p>}
      {isError && !data && <p role="alert" className="mt-3 text-[13px]">We could not load the documents. <button type="button" className={LINK} onClick={() => refetch()}>Try again</button></p>}
      {!data && !isError && <div className="mt-3 h-10 animate-pulse rounded-md bg-muted motion-reduce:animate-none" role="status" aria-label="Loading documents" />}
      {data && !!cbp?.requests.length && <Requests requests={cbp.requests} onAnswer={canEdit && !cbp.cannotSend ? onAnswer : undefined} />}
      {data && current.length === 0 && <p className="mt-3 text-[13px] text-muted-foreground">{all.length === 0 ? 'No documents yet.' : 'Every document here was replaced.'}</p>}
      {own.length > 0 && (
        <ul className="mt-1 divide-y divide-border/60">
          {own.map((d) => (
            <Row key={d.id} document={d} sent={sentOf(d)} action={canEdit && (
              <>
                {sendButton(d)}
                <Button type="button" variant="ghost" size="sm" className="-ml-2 h-8 px-2 sm:ml-0" aria-label={stays(d) ? `Mark ${d.fileName} as replaced` : `Remove ${d.fileName}`} onClick={() => setOpen({ what: stays(d) ? 'replace' : 'remove', document: d })}>
                  {stays(d) ? 'Mark as replaced' : 'Remove'}
                </Button>
              </>
            )} />
          ))}
        </ul>
      )}
      {fromIsf.length > 0 && (
        <div className="mt-2 border-t border-border/60 pt-3">
          <h3 className="text-[13px] font-medium">On the <Link to={`/shipments/${fromIsf[0].on.id}`} className={LINK}>ISF of this entry</Link></h3>
          <ul className="divide-y divide-border/60">{fromIsf.map((d) => <Row key={d.id} document={d} sent={sentOf(d)} action={sendButton(d)} />)}</ul>
        </div>
      )}
      {withoutFile.length > 0 && (
        <div className="mt-2 border-t border-border/60 pt-3">
          <h3 className="text-[13px] font-medium">Sent to CBP, but the file is not here</h3>
          <p className={cn('mt-0.5', NOTE)}>Add the file again, so that it is kept with the entry. Do not send it again.</p>
          <AtCbp sent={withoutFile} />
        </div>
      )}
      {replaced.length > 0 && (
        <details className="mt-2 border-t border-border/60 pt-3">
          <summary className="cursor-pointer text-[13px] font-medium">{replaced.length} replaced</summary>
          <ul className="divide-y divide-border/60">{replaced.map((d) => <Row key={d.id} document={d} sent={sentOf(d)} />)}</ul>
        </details>
      )}
      {open?.what === 'add' && <AddDocuments kind={kind} id={id} onClose={close} />}
      {open?.what === 'remove' && <RemoveDocument kind={kind} id={id} document={open.document} onClose={close} />}
      {open?.what === 'pick' && <PickDocument request={open.answers} documents={sendable} onPick={(document) => setOpen({ what: 'send', document, answers: open.answers })} onClose={close} />}
      {open?.what === 'send' && cbp && <SendToCbp entryId={id} document={open.document} about={cbp} answers={open.answers} onClose={close} />}
      {open?.what === 'replace' && <ReplaceDocument kind={kind} id={id} document={open.document} onClose={close} />}
    </section>
  );
}
