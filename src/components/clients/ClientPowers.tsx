/** A client's powers of attorney: which are valid, until when, and the signed documents. */
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { clientsApi } from '@/api/client';
import { Download, Pencil, Plus, Trash2, Upload } from '@/components/icons';
import { FILL, TINT } from '@/components/dashboard/tones';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { usePowerChange, usePowers } from '@/hooks/useClients';
import { formatDay } from '@/lib/calendarDay';
import { cn } from '@/lib/utils';
import type { Client, PowerOfAttorney } from '@/types/client';
import { Section } from './fields';
import { FILE_TYPES, PowerDialog, RevokeDialog } from './PowerDialog';

const day = (d: string | null) => (d ? formatDay(d) : '');
const STATUS = {
  valid: { tone: 'done', words: (p: PowerOfAttorney) => (p.lastDay ? `Valid until ${day(p.lastDay)}` : 'No end date') },
  ending: { tone: 'soon', words: (p: PowerOfAttorney) => `Ends ${day(p.lastDay)}` },
  unsure: { tone: 'soon', words: () => 'May have expired' },
  expired: { tone: 'urgent', words: (p: PowerOfAttorney) => `Expired ${day(p.lastDay)}` },
  revoked: { tone: 'calm', words: (p: PowerOfAttorney) => `Revoked ${day(p.revokedOn)}` },
} as const;

type Open = { what: 'edit' | 'revoke' | 'remove'; power: PowerOfAttorney } | { what: 'removeFile'; power: PowerOfAttorney; file: PowerOfAttorney['files'][number] } | { what: 'add' };

/** `goTo`: scroll here, again whenever it changes. */
export function ClientPowers({ client, role, goTo }: { client: Client; role: string; goTo?: string }) {
  const powers = usePowers(client.id);
  const [open, setOpen] = useState<Open | null>(null);
  const canEdit = role !== 'viewer';
  const isAdmin = role === 'admin' || role === 'owner';
  const close = () => setOpen(null);
  const here = useRef<HTMLDivElement>(null);
  const loaded = !!powers.data;
  useEffect(() => { if (loaded && goTo) here.current?.scrollIntoView({ block: 'start' }); }, [loaded, goTo]);
  const none = powers.data && !powers.data.some((p) => p.status === 'valid' || p.status === 'ending');
  return (
    <div ref={here} className="scroll-mt-24 mx-auto max-w-[1080px] -mx-2 sm:mx-auto sm:w-full">
      <div className="rounded-xl border border-border/70 bg-card shadow-card">
        <Section title="Powers of attorney" about="You need a valid one before you do customs business for this client.">
          {powers.isPending && <div className="h-10 animate-pulse rounded-md bg-muted motion-reduce:animate-none" role="status" aria-label="Loading powers of attorney" />}
          {powers.isError && !powers.data && <p role="alert" className="text-[13px]">We could not load the powers of attorney. <button type="button" className="font-medium underline underline-offset-2" onClick={() => powers.refetch()}>Try again</button></p>}
          {powers.data && (
            <>
              {none && <p className={cn('text-[13px]', powers.data.length > 0 && 'mb-4 rounded-lg bg-urgent-tint px-3 py-2 text-urgent')}>{powers.data.length > 0 ? powers.data.some((p) => p.status === 'unsure') ? 'None of these is known to be valid now.' : 'None of these is valid now.' : 'None on file.'}</p>}
              {!client.legalForm && powers.data.length > 0 && <p className="mb-4 rounded-lg bg-muted px-3 py-2 text-[13px]">Choose the client's legal form above. From a partnership, a power of attorney lasts two years at most.</p>}
              <ul className="divide-y divide-border/70">
                {powers.data.map((p) => <PowerRow key={p.id} client={client} power={p} canEdit={canEdit} isAdmin={isAdmin} onOpen={setOpen} />)}
              </ul>
              {canEdit && <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setOpen({ what: 'add' })}><Plus aria-hidden />Add a power of attorney</Button>}
            </>
          )}
        </Section>
      </div>
      {(open?.what === 'add' || open?.what === 'edit') && <PowerDialog client={client} power={open.what === 'edit' ? open.power : undefined} onClose={close} />}
      {open?.what === 'revoke' && <RevokeDialog client={client} power={open.power} onClose={close} />}
      {(open?.what === 'remove' || open?.what === 'removeFile') && <RemoveDialog client={client} power={open.power} file={open.what === 'removeFile' ? open.file : undefined} onClose={close} />}
    </div>
  );
}

function PowerRow({ client, power: p, canEdit, isAdmin, onOpen }: { client: Client; power: PowerOfAttorney; canEdit: boolean; isAdmin: boolean; onOpen: (open: Open) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const upload = usePowerChange(client.id, (input: { file: File; letter: boolean }) => clientsApi.addPowerFile(client.id, p.id, input.file, input.letter));
  const letter = useRef(false);
  const pick = (isLetter: boolean) => { letter.current = isLetter; picker.current?.click(); };
  const { tone, words } = STATUS[p.status];
  const title = p.kind === 'GENERAL' ? 'General' : `Limited: ${p.scope}`;
  const about = `${title}, signed ${day(p.signedOn)}`;

  const onDownload = async (file: PowerOfAttorney['files'][number]) => {
    try {
      const { blob } = await clientsApi.powerFile(client.id, p.id, file.id);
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
  const onPick = async (file?: File) => {
    if (!file) return;
    try {
      await upload.mutateAsync({ file, letter: letter.current });
      toast.success('File added.');
    } catch (err: any) {
      toast.error(err?.body?.error || 'The file was not added. Check your connection and try again.');
    }
  };

  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="break-words text-[13px] font-medium">{title}</p>
          <p className="mt-0.5 break-words text-[12.5px] text-muted-foreground">Signed {day(p.signedOn)} by {p.signerName}{p.signerTitle && `, ${p.signerTitle}`}</p>
          {p.revokedNote && <p className="mt-0.5 break-words text-[12.5px] text-muted-foreground">{p.revokedNote}</p>}
          {p.twoYearLimit && p.status !== 'revoked' && <p className="mt-0.5 text-[12.5px] text-muted-foreground">From a partnership: two years at most.</p>}
        </div>
        <span className={cn('inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium', TINT[tone])}>
          <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', FILL[tone])} />
          {words(p)}
        </span>
      </div>
      {p.files.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {p.files.map((f) => (
            <li key={f.id} className="flex items-center gap-1 text-[13px]">
              {canEdit ? (
                <button type="button" onClick={() => onDownload(f)} className="inline-flex min-w-0 items-center gap-1.5 py-1 outline-none can-hover:hover:underline focus-visible:underline" aria-label={`Download ${f.fileName}`}>
                  <Download className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="truncate">{f.fileName}</span>
                </button>
              ) : <span className="min-w-0 truncate py-1">{f.fileName}</span>}
              {f.revocation && <span className="shrink-0 text-[12.5px] text-muted-foreground">(revocation)</span>}
              {isAdmin && <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground" aria-label={`Remove ${f.fileName}`} onClick={() => onOpen({ what: 'removeFile', power: p, file: f })}><Trash2 aria-hidden /></Button>}
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-[12.5px] text-muted-foreground">No signed document added yet.</p>}
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-x-1 gap-y-1 -ml-2">
          <input ref={picker} type="file" accept={FILE_TYPES} className="hidden" aria-label={`File for ${about}`} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; onPick(file); }} />
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={upload.isPending} onClick={() => pick(false)}><Upload aria-hidden />{upload.isPending ? 'Adding…' : 'Add a file'}</Button>
          {p.revokedOn && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={upload.isPending} onClick={() => pick(true)}>Add the revocation letter</Button>}
          {p.status !== 'revoked' && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Edit ${about}`} onClick={() => onOpen({ what: 'edit', power: p })}><Pencil aria-hidden />Edit</Button>}
          {isAdmin && p.status !== 'revoked' && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Mark as revoked: ${about}`} onClick={() => onOpen({ what: 'revoke', power: p })}>Mark as revoked</Button>}
          {isAdmin && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Remove ${about}`} onClick={() => onOpen({ what: 'remove', power: p })}>Remove</Button>}
        </div>
      )}
    </li>
  );
}

function RemoveDialog({ client, power, file, onClose }: { client: Client; power: PowerOfAttorney; file?: { id: string; fileName: string }; onClose: () => void }) {
  const remove = usePowerChange(client.id, async () => { await (file ? clientsApi.removePowerFile(client.id, power.id, file.id) : clientsApi.removePower(client.id, power.id)); });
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
          <AlertDialogTitle>{file ? `Remove ${file.fileName}?` : 'Remove this power of attorney?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {file ? 'Only for a file added by mistake. ' : 'Only for one added by mistake. If your client ended it, mark it as revoked instead. '}
            Brokers must keep powers of attorney for years, so it is hidden from your team, not erased.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={remove.isPending} onClick={(e) => { e.preventDefault(); onRemove(); }}>{remove.isPending ? 'Removing…' : 'Remove'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
