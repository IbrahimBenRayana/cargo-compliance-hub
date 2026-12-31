/** A client's powers of attorney: which are valid, until when, and the signed documents. */
import { useState } from 'react';
import { powersApi } from '@/api/client';
import { Pencil, Plus } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useClientRecords } from '@/hooks/useClients';
import { formatDay } from '@/lib/calendarDay';
import { cn } from '@/lib/utils';
import type { Client, PowerOfAttorney, RecordFile } from '@/types/client';
import { PowerDialog, RevokeDialog } from './PowerDialog';
import { can } from './recordForm';
import { AddFile, RecordFiles, RecordSection, RemoveDialog, StatusPill } from './RecordParts';

const day = (d: string | null) => (d ? formatDay(d) : '');
const STATUS = {
  valid: { tone: 'done', words: (p: PowerOfAttorney) => (p.lastDay ? `Valid until ${day(p.lastDay)}` : 'No end date') },
  ending: { tone: 'soon', words: (p: PowerOfAttorney) => `Ends ${day(p.lastDay)}` },
  unsure: { tone: 'soon', words: () => 'May have expired' },
  expired: { tone: 'urgent', words: (p: PowerOfAttorney) => `Expired ${day(p.lastDay)}` },
  revoked: { tone: 'calm', words: (p: PowerOfAttorney) => `Revoked ${day(p.revokedOn)}` },
} as const;

type Open = { what: 'add' } | { what: 'edit' | 'revoke' | 'remove'; power: PowerOfAttorney; file?: RecordFile };

/** `goTo`: scroll here, again whenever it changes. */
export function ClientPowers({ client, role, goTo }: { client: Client; role: string; goTo?: string }) {
  const records = useClientRecords(client.id, powersApi);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <RecordSection title="Powers of attorney" about="You need a valid one before you do customs business for this client." what="powers of attorney" records={records} goTo={goTo}>
        {(powers) => (
          <>
            {!powers.some((p) => p.status === 'valid' || p.status === 'ending') && <p className={cn('text-[13px]', powers.length > 0 && 'mb-4 rounded-lg bg-urgent-tint px-3 py-2 text-urgent')}>{powers.length > 0 ? powers.some((p) => p.status === 'unsure') ? 'None of these is known to be valid now.' : 'None of these is valid now.' : 'None on file.'}</p>}
            {!client.legalForm && powers.length > 0 && <p className="mb-4 rounded-lg bg-muted px-3 py-2 text-[13px]">Choose the client's legal form above. From a partnership, a power of attorney lasts two years at most.</p>}
            <ul className="divide-y divide-border/70">
              {powers.map((p) => <PowerRow key={p.id} client={client} power={p} role={role} onOpen={setOpen} />)}
            </ul>
            {can(role).canEdit && <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setOpen({ what: 'add' })}><Plus aria-hidden />Add a power of attorney</Button>}
          </>
        )}
      </RecordSection>
      {open?.what === 'add' && <PowerDialog client={client} onClose={close} />}
      {open?.what === 'edit' && <PowerDialog client={client} power={open.power} onClose={close} />}
      {open?.what === 'revoke' && <RevokeDialog client={client} power={open.power} onClose={close} />}
      {open?.what === 'remove' && <RemoveDialog clientId={client.id} api={powersApi} id={open.power.id} file={open.file} title="Remove this power of attorney?" about="Only for one added by mistake. If your client ended it, mark it as revoked instead." onClose={close} />}
    </>
  );
}

function PowerRow({ client, power: p, role, onOpen }: { client: Client; power: PowerOfAttorney; role: string; onOpen: (open: Open) => void }) {
  const { canEdit, isAdmin } = can(role);
  const { tone, words } = STATUS[p.status];
  const title = p.kind === 'GENERAL' ? 'General' : `Limited: ${p.scope}`;
  const about = `${title}, signed ${day(p.signedOn)}`;
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="break-words text-[13px] font-medium">{title}</p>
          <p className="mt-0.5 break-words text-[12.5px] text-muted-foreground">Signed {day(p.signedOn)} by {p.signerName}{p.signerTitle && `, ${p.signerTitle}`}</p>
          {p.revokedNote && <p className="mt-0.5 break-words text-[12.5px] text-muted-foreground">{p.revokedNote}</p>}
          {p.keepUntil && <p className="mt-0.5 text-[12.5px] text-muted-foreground">Keep it until at least {day(p.keepUntil)}, and for five years after you last did business for this client.</p>}
          {p.twoYearLimit && p.status !== 'revoked' && <p className="mt-0.5 text-[12.5px] text-muted-foreground">From a partnership: two years at most.</p>}
        </div>
        <StatusPill tone={tone}>{words(p)}</StatusPill>
      </div>
      <RecordFiles clientId={client.id} api={powersApi} id={p.id} files={p.files} role={role} none="No signed document added yet." onRemove={(file) => onOpen({ what: 'remove', power: p, file })} />
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-x-1 gap-y-1 -ml-2">
          <AddFile clientId={client.id} api={powersApi} id={p.id} about={about} letter={!!p.revokedOn} />
          {p.status !== 'revoked' && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Edit ${about}`} onClick={() => onOpen({ what: 'edit', power: p })}><Pencil aria-hidden />Edit</Button>}
          {isAdmin && p.status !== 'revoked' && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Mark as revoked: ${about}`} onClick={() => onOpen({ what: 'revoke', power: p })}>Mark as revoked</Button>}
          {isAdmin && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Remove ${about}`} onClick={() => onOpen({ what: 'remove', power: p })}>Remove</Button>}
        </div>
      )}
    </li>
  );
}
