/** Adding, correcting and revoking a power of attorney. */
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { clientsApi } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { usePowerChange } from '@/hooks/useClients';
import { shownAs } from '@/lib/openRecord';
import type { Client, PowerInput, PowerOfAttorney } from '@/types/client';
import { FINISH_DATE, unfinishedDate } from './clientDraft';
import { PickField, TextField } from './fields';

export const FILE_TYPES = 'application/pdf,image/jpeg,image/png';
const KINDS = [{ value: 'GENERAL', label: 'General: all customs business' }, { value: 'LIMITED', label: 'Limited: only what it states' }];

type Errors = Record<string, string>;
const errorsOf = (body: any): Errors => Object.fromEntries((body?.issues ?? []).map((i: { field: string; message: string }) => [i.field.replace(/^power\./, ''), i.message]));
const messageOf = (err: any, otherwise: string) => (err?.body?.code === 'INVALID' ? 'Not saved. Check the fields marked below.' : err?.body?.error || otherwise);

/** Stays open when somebody clicks beside it: what was typed is not lost. */
function Shell({ title, about, refusal, onRefuse, busy, submit, onSubmit, onClose, children }: {
  title: string; about: string; refusal: string; onRefuse: (message: string) => void; busy: boolean; submit: string; onSubmit: () => void; onClose: () => void; children: React.ReactNode;
}) {
  const box = useRef<HTMLParagraphElement>(null);
  // It is at the top, and on a phone the button is far below it.
  useEffect(() => { if (refusal && !busy) box.current?.focus(); }, [refusal, busy]);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        <form noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (busy) return; if (unfinishedDate(e.currentTarget)) onRefuse(FINISH_DATE); else onSubmit(); }}>
          {refusal && <p ref={box} role="alert" tabIndex={-1} className="scroll-mt-6 rounded-lg outline-none bg-urgent-tint px-3 py-2 text-[13px] text-urgent">{refusal}</p>}
          <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">{children}</fieldset>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy}>{busy ? 'Saving…' : submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PowerDialog({ client, power, onClose }: { client: Client; power?: PowerOfAttorney; onClose: () => void }) {
  const [saved, setSaved] = useState(power);
  const newId = useRef(crypto.randomUUID());
  const [draft, setDraft] = useState({
    kind: power?.kind ?? 'GENERAL', scope: power?.scope ?? '', signerName: power?.signerName ?? '', signerTitle: power?.signerTitle ?? '', signedOn: power?.signedOn ?? '', expiresOn: power?.expiresOn ?? '',
  });
  const [file, setFile] = useState<File>();
  const [errors, setErrors] = useState<Errors>({});
  const [refusal, setRefusal] = useState('');
  const fileId = useId();
  const save = usePowerChange(client.id, (input: PowerInput) => (saved ? clientsApi.updatePower(client.id, saved.id, shownAs(saved), input) : clientsApi.addPower(client.id, newId.current, shownAs({ version: 1 }), input)));
  const upload = usePowerChange(client.id, (input: { id: string; file: File }) => clientsApi.addPowerFile(client.id, input.id, input.file));
  const text = (name: keyof typeof draft) => ({ value: draft[name], onChange: (v: string) => setDraft((d) => ({ ...d, [name]: v })), error: errors[name] });

  const onSubmit = async () => {
    setErrors({}); setRefusal('');
    let done: PowerOfAttorney;
    try {
      done = (await save.mutateAsync(draft as PowerInput)).power;
      setSaved(done);
    } catch (err: any) {
      setErrors(errorsOf(err?.body));
      setRefusal(messageOf(err, 'Not saved. Check your connection and try again.'));
      return;
    }
    if (file) {
      try {
        await upload.mutateAsync({ id: done.id, file });
      } catch (err: any) {
        setRefusal(`The details are saved, but the file was not added. ${err?.body?.error || 'Check your connection and try again.'}`);
        return;
      }
    }
    toast.success(power ? 'Power of attorney saved.' : 'Power of attorney added.');
    onClose();
  };

  return (
    <Shell
      title={power ? 'Edit power of attorney' : 'Add a power of attorney'} about={`Signed by ${client.name}. For your own records: it is not sent to CBP.`}
      refusal={refusal} onRefuse={setRefusal} busy={save.isPending || upload.isPending} submit={power ? 'Save changes' : 'Add'} onSubmit={onSubmit} onClose={onClose}
    >
      <PickField label="Covers" required empty="Choose" className="sm:col-span-2" options={KINDS} {...text('kind')} />
      {draft.kind === 'LIMITED' && <TextField label="What it covers" required className="sm:col-span-2" hint="For example one port, or one shipment." {...text('scope')} />}
      <TextField label="Signed by" required {...text('signerName')} />
      <TextField label="Their title" {...text('signerTitle')} />
      <TextField label="Date signed" required type="date" {...text('signedOn')} />
      <TextField label="End date" type="date" hint={client.legalForm === 'PARTNERSHIP' ? 'Only if it states one. From a partnership it lasts two years at most.' : 'Only if the document states one.'} {...text('expiresOn')} />
      {!power && (
        <div className="min-w-0 sm:col-span-2">
          <label htmlFor={fileId} className="mb-1 block text-[13px] font-medium">Signed document</label>
          <input id={fileId} type="file" accept={FILE_TYPES} aria-describedby={`${fileId}-note`} onChange={(e) => setFile(e.target.files?.[0])} className="block w-full min-w-0 text-[13px] file:mr-3 file:h-8 file:rounded-md file:border file:border-solid file:border-input file:bg-background file:px-3 file:text-[13px]" />
          <p id={`${fileId}-note`} className="mt-1 text-[12.5px] text-muted-foreground">PDF, JPEG or PNG, up to 10 MB. You can also add it later.</p>
        </div>
      )}
    </Shell>
  );
}

export function RevokeDialog({ client, power, onClose }: { client: Client; power: PowerOfAttorney; onClose: () => void }) {
  const [revokedOn, setRevokedOn] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [refusal, setRefusal] = useState('');
  const revoke = usePowerChange(client.id, () => clientsApi.revokePower(client.id, power.id, { version: power.version, revokedOn, note }));
  const onSubmit = async () => {
    setErrors({}); setRefusal('');
    try {
      await revoke.mutateAsync(undefined);
    } catch (err: any) {
      setErrors(errorsOf(err?.body));
      setRefusal(messageOf(err, 'Not saved. Check your connection and try again.'));
      return;
    }
    toast.success('Marked as revoked. It stays in your records.');
    onClose();
  };
  return (
    <Shell
      title="Mark as revoked?" about="This cannot be undone here. It does not tell CBP: a revocation counts once CBP has received written notice, which you or your client send."
      refusal={refusal} onRefuse={setRefusal} busy={revoke.isPending} submit="Mark as revoked" onSubmit={onSubmit} onClose={onClose}
    >
      <TextField label="Date revoked" required type="date" value={revokedOn} onChange={setRevokedOn} error={errors.revokedOn} />
      <TextField label="Note" value={note} onChange={setNote} error={errors.note} />
    </Shell>
  );
}
