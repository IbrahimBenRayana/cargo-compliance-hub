/** Permission to use the bonded carrier's bond (docs/specs/native-inbond.md, P2-3). A missing one is a warning, never a block. */
import { useState } from 'react';
import { bondPermissionApi, type BondPermission as Permission, type InbondDetailResponse } from '@/api/client';
import { PickField, TextField } from '@/components/clients/fields';
import { FileField, Shell } from '@/components/clients/RecordDialog';
import { AddFile, RecordFiles, RemoveDialog } from '@/components/clients/RecordParts';
import { can, useRecordForm } from '@/components/clients/recordForm';
import { AlertTriangle, CheckCircle2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { formatDay } from '@/lib/calendarDay';
import type { RecordFile } from '@/types/client';

/** `sent`: CBP already has it. `over`: it was exported or cancelled, so nobody has to ask for one any more. */
interface Props { filingId: string; carrierId?: string; permission: InbondDetailResponse['bondPermission']; sent?: boolean; over?: boolean }

export function BondPermission({ carrierId, permission, ...p }: Props) {
  if (!permission || !carrierId || (p.over && permission.status === 'none')) return null;
  return <Shown {...p} carrierId={carrierId} permission={permission.status === 'none' ? undefined : (permission as Permission)} />;
}

const TITLE = {
  none: 'No permission on file to use this bond',
  own: 'This in-bond moves under your own bond',
  valid: 'Permission to use this bond is on file',
  expired: 'The permission to use this bond has ended',
};

function Shown({ filingId, carrierId, permission: p, sent, over }: { filingId: string; carrierId: string; permission?: Permission; sent?: boolean; over?: boolean }) {
  const { data: user } = useCurrentUser();
  const [open, setOpen] = useState<{ what: 'edit'; permission?: Permission } | { what: 'remove'; file?: RecordFile } | null>(null);
  const role = user?.role ?? 'viewer';
  const { canEdit, isAdmin } = can(role);
  const status = p?.status ?? 'none';
  const warn = (status === 'none' || status === 'expired') && !over;
  const Icon = warn ? AlertTriangle : CheckCircle2;
  const close = () => setOpen(null);
  return (
    <section aria-label="Permission to use the bond" className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${warn ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{TITLE[status]}</p>
        {status === 'none' && <p className="text-xs text-muted-foreground">Bonded carrier {carrierId}. If the bond belongs to another company, you need its written permission.{!sent && ' You can still send this in-bond.'}</p>}
        {p && !p.own && (
          <>
            <p className="break-words text-xs text-muted-foreground">
              Given by {p.givenBy} on {formatDay(p.givenOn!)}. {p.expiresOn ? `${status === 'expired' ? 'Ended' : 'Valid until'} ${formatDay(p.expiresOn)}.` : 'No end date.'}
            </p>
            <RecordFiles clientId={filingId} api={bondPermissionApi} id={p.id} files={p.files} role={role} none="No signed document added yet." onRemove={(file) => setOpen({ what: 'remove', file })} />
          </>
        )}
        {canEdit && (
          <div className="-ml-2 mt-1 flex flex-wrap gap-1">
            <Button type="button" variant="ghost" size="sm" className="h-8 px-2" onClick={() => setOpen({ what: 'edit', permission: p })}>{!p ? 'Add permission' : p.own ? 'Change' : 'Edit permission'}</Button>
            {p && !p.own && <AddFile clientId={filingId} api={bondPermissionApi} id={p.id} about="the permission to use the bond" />}
            {p && isAdmin && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" onClick={() => setOpen({ what: 'remove' })}>{p.own ? 'Remove' : 'Remove permission'}</Button>}
          </div>
        )}
      </div>
      {/* What it was opened with: the page reads it again while the dialog may still be busy with the file. */}
      {open?.what === 'edit' && <PermissionDialog filingId={filingId} carrierId={carrierId} permission={open.permission} onClose={close} />}
      {open?.what === 'remove' && p && <RemoveDialog clientId={filingId} api={bondPermissionApi} id={p.id} file={open.file} title="Remove this permission?" about="Only for one added by mistake. If it ended, enter its last day instead." onClose={close} />}
    </section>
  );
}

const WHOSE = [{ value: 'other', label: "Another company's" }, { value: 'own', label: 'Our own' }];

function PermissionDialog({ filingId, carrierId, permission: p, onClose }: { filingId: string; carrierId: string; permission?: Permission; onClose: () => void }) {
  const [draft, setDraft] = useState({ whose: p?.own ? 'own' : 'other', givenBy: p?.givenBy ?? '', givenOn: p?.givenOn ?? '', expiresOn: p?.expiresOn ?? '' });
  const { whose, ...given } = draft;
  const own = whose === 'own';
  const { errors, setFile, shell } = useRecordForm({
    clientId: filingId, api: bondPermissionApi, record: p, input: { ...given, own, carrierId }, done: 'Permission saved.', onClose,
  });
  const text = (name: keyof typeof given) => ({ value: draft[name], onChange: (v: string) => setDraft((d) => ({ ...d, [name]: v })), error: errors[name] });
  return (
    <Shell {...shell} title={p ? 'Edit permission' : 'Permission to use this bond'} about={`For every in-bond with bonded carrier ${carrierId}. For your own records: it is not sent to CBP.`} submit={p ? 'Save changes' : 'Save'}>
      <PickField label="Whose bond is it?" required empty="Choose" className="sm:col-span-2" options={WHOSE} value={whose} onChange={(v) => { setDraft((d) => ({ ...d, whose: v || 'other' })); setFile(undefined); }} />
      {!own && (
        <>
          <TextField label="Given by" required className="sm:col-span-2" hint="The person and the company that signed it." {...text('givenBy')} />
          <TextField label="Date given" required type="date" {...text('givenOn')} />
          <TextField label="Last day" type="date" hint="Only if it states one." {...text('expiresOn')} />
          {!p && <FileField label="Signed document" note="You can also add it later." onChange={setFile} />}
        </>
      )}
    </Shell>
  );
}
