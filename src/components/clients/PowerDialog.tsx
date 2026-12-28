/** Adding, correcting and revoking a power of attorney. */
import { useState } from 'react';
import { toast } from 'sonner';
import { powersApi } from '@/api/client';
import { useRecordChange } from '@/hooks/useClients';
import type { Client, PowerInput, PowerOfAttorney } from '@/types/client';
import { PickField, TextField } from './fields';
import { FileField, Shell } from './RecordDialog';
import { useRecordForm, useRefusal } from './recordForm';

const KINDS = [{ value: 'GENERAL', label: 'General: all customs business' }, { value: 'LIMITED', label: 'Limited: only what it states' }];

export function PowerDialog({ client, power, onClose }: { client: Client; power?: PowerOfAttorney; onClose: () => void }) {
  const [draft, setDraft] = useState({
    kind: power?.kind ?? 'GENERAL', scope: power?.scope ?? '', signerName: power?.signerName ?? '', signerTitle: power?.signerTitle ?? '', signedOn: power?.signedOn ?? '', expiresOn: power?.expiresOn ?? '',
  });
  const { errors, setFile, shell } = useRecordForm({ clientId: client.id, api: powersApi, record: power, input: draft as PowerInput, done: power ? 'Power of attorney saved.' : 'Power of attorney added.', onClose });
  const text = (name: keyof typeof draft) => ({ value: draft[name], onChange: (v: string) => setDraft((d) => ({ ...d, [name]: v })), error: errors[name] });
  return (
    <Shell {...shell} title={power ? 'Edit power of attorney' : 'Add a power of attorney'} about={`Signed by ${client.name}. For your own records: it is not sent to CBP.`} submit={power ? 'Save changes' : 'Add'}>
      <PickField label="Covers" required empty="Choose" className="sm:col-span-2" options={KINDS} {...text('kind')} />
      {draft.kind === 'LIMITED' && <TextField label="What it covers" required className="sm:col-span-2" hint="For example one port, or one shipment." {...text('scope')} />}
      <TextField label="Signed by" required {...text('signerName')} />
      <TextField label="Their title" {...text('signerTitle')} />
      <TextField label="Date signed" required type="date" {...text('signedOn')} />
      <TextField label="End date" type="date" hint={client.legalForm === 'PARTNERSHIP' ? 'Only if it states one. From a partnership it lasts two years at most.' : 'Only if the document states one.'} {...text('expiresOn')} />
      {!power && <FileField label="Signed document" note="You can also add it later." onChange={setFile} />}
    </Shell>
  );
}

export function RevokeDialog({ client, power, onClose }: { client: Client; power: PowerOfAttorney; onClose: () => void }) {
  const [revokedOn, setRevokedOn] = useState('');
  const [note, setNote] = useState('');
  const { errors, refusal, setRefusal, attempt } = useRefusal();
  const revoke = useRecordChange(client.id, powersApi, () => powersApi.revoke(client.id, power.id, { version: power.version, revokedOn, note }));
  const onSubmit = async () => {
    if (!await attempt(() => revoke.mutateAsync(undefined))) return;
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
