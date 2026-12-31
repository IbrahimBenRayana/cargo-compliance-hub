/** What the sections with records on a client page share: the card, the status, the files, and removing. */
import { useEffect, useRef } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ClientRecordsApi } from '@/api/client';
import { Download, Trash2, Upload } from '@/components/icons';
import { FILL, TINT } from '@/components/dashboard/tones';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useRecordChange } from '@/hooks/useClients';
import { cn } from '@/lib/utils';
import type { RecordFile } from '@/types/client';
import { Section } from './fields';
import { can, FILE_TYPES } from './recordForm';

type Api = Pick<ClientRecordsApi<any, any>, 'name' | 'addFile' | 'file' | 'remove' | 'removeFile'> & { cacheKey?: (ownerId: string) => string[] };

/** `goTo`: scroll here, again whenever it changes. `what`: "powers of attorney". */
export function RecordSection<R>({ title, about, what, records, goTo, children }: { title: string; about: string; what: string; records: UseQueryResult<R[]>; goTo?: string; children: (records: R[]) => React.ReactNode }) {
  const here = useRef<HTMLDivElement>(null);
  const loaded = !!records.data;
  useEffect(() => { if (loaded && goTo) here.current?.scrollIntoView({ block: 'start' }); }, [loaded, goTo]);
  return (
    <div ref={here} className="scroll-mt-24 mx-auto max-w-[1080px] -mx-2 sm:mx-auto sm:w-full">
      <div className="rounded-xl border border-border/70 bg-card shadow-card">
        <Section title={title} about={about}>
          {records.isPending && <div className="h-10 animate-pulse rounded-md bg-muted motion-reduce:animate-none" role="status" aria-label={`Loading ${what}`} />}
          {records.isError && !records.data && <p role="alert" className="text-[13px]">We could not load the {what}. <button type="button" className="font-medium underline underline-offset-2" onClick={() => records.refetch()}>Try again</button></p>}
          {records.data && children(records.data)}
        </Section>
      </div>
    </div>
  );
}

export function StatusPill({ tone, children }: { tone: keyof typeof TINT & keyof typeof FILL; children: React.ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium', TINT[tone])}>
      <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', FILL[tone])} />
      {children}
    </span>
  );
}

export function RecordFiles({ clientId, api, id, files, role, none, onRemove }: { clientId: string; api: Api; id: string; files: RecordFile[]; role: string; none: string; onRemove: (file: RecordFile) => void }) {
  const { canEdit, isAdmin } = can(role);
  const onDownload = async (file: RecordFile) => {
    try {
      const { blob } = await api.file(clientId, id, file.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('The file could not be downloaded.');
    }
  };
  if (files.length === 0) return <p className="mt-2 text-[12.5px] text-muted-foreground">{none}</p>;
  return (
    <ul className="mt-2 space-y-1">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-1 text-[13px]">
          {canEdit ? (
            <button type="button" onClick={() => onDownload(f)} className="inline-flex min-w-0 items-center gap-1.5 py-1 outline-none can-hover:hover:underline focus-visible:underline" aria-label={`Download ${f.fileName}`}>
              <Download className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate">{f.fileName}</span>
            </button>
          ) : <span className="min-w-0 truncate py-1">{f.fileName}</span>}
          {f.revocation && <span className="shrink-0 text-[12.5px] text-muted-foreground">(revocation)</span>}
          {isAdmin && <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground" aria-label={`Remove ${f.fileName}`} onClick={() => onRemove(f)}><Trash2 aria-hidden /></Button>}
        </li>
      ))}
    </ul>
  );
}

/** `about`: which record, for who cannot see the row. `letter`: also offer to add a revocation letter. */
export function AddFile({ clientId, api, id, about, letter }: { clientId: string; api: Api; id: string; about: string; letter?: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const isLetter = useRef(false);
  const upload = useRecordChange(clientId, api, (input: { file: File; letter: boolean }) => api.addFile(clientId, id, input.file, input.letter));
  const pick = (chosen: boolean) => { isLetter.current = chosen; picker.current?.click(); };
  const onPick = async (file?: File) => {
    if (!file) return;
    try {
      await upload.mutateAsync({ file, letter: isLetter.current });
      toast.success('File added.');
    } catch (err: any) {
      toast.error(err?.body?.error || 'The file was not added. Check your connection and try again.');
    }
  };
  return (
    <>
      <input ref={picker} type="file" accept={FILE_TYPES} className="hidden" aria-label={`File for ${about}`} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; onPick(file); }} />
      <Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={upload.isPending} onClick={() => pick(false)}><Upload aria-hidden />{upload.isPending ? 'Adding…' : 'Add a file'}</Button>
      {letter && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={upload.isPending} onClick={() => pick(true)}>Add the revocation letter</Button>}
    </>
  );
}

/** Hides a record, or one of its files. `about` says when that is right. */
export function RemoveDialog({ clientId, api, id, file, title, about, onClose }: { clientId: string; api: Api; id: string; file?: RecordFile; title: string; about: string; onClose: () => void }) {
  const remove = useRecordChange(clientId, api, async () => { await (file ? api.removeFile(clientId, id, file.id) : api.remove(clientId, id)); });
  const onRemove = async () => {
    try {
      await remove.mutateAsync(undefined);
      onClose();
    } catch (err: any) {
      // Gone already: removed before, and the answer got lost.
      if (err?.status === 404) return onClose();
      toast.error(err?.body?.error || 'Not removed. Check your connection and try again.');
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !remove.isPending) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{file ? `Remove ${file.fileName}?` : title}</AlertDialogTitle>
          <AlertDialogDescription>{file ? 'Only for a file added by mistake.' : about} Brokers must keep these records for years, so it is hidden from your team, not erased.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={remove.isPending} onClick={(e) => { e.preventDefault(); onRemove(); }}>{remove.isPending ? 'Removing…' : 'Remove'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
