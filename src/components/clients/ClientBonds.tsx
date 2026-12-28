/** A client's customs bonds: for which importer number, how much, and until when. */
import { useState } from 'react';
import { bondsApi } from '@/api/client';
import { Pencil, Plus } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useClientRecords } from '@/hooks/useClients';
import { formatDay } from '@/lib/calendarDay';
import type { Bond, Client, RecordFile } from '@/types/client';
import { BondDialog } from './BondDialog';
import { ACTIVITIES, dollars, lowest } from './bondWords';
import { can } from './recordForm';
import { AddFile, RecordFiles, RecordSection, RemoveDialog, StatusPill } from './RecordParts';

const day = (d: string | null) => (d ? formatDay(d) : '');
const STATUS = {
  active: { tone: 'done', words: () => 'Active' },
  ending: { tone: 'soon', words: (b: Bond) => `Ends ${day(b.terminatedOn)}` },
  upcoming: { tone: 'calm', words: (b: Bond) => `Starts ${day(b.effectiveOn)}` },
  single: { tone: 'calm', words: () => 'One shipment only' },
  ended: { tone: 'urgent', words: (b: Bond) => `Ended ${day(b.terminatedOn)}` },
} as const;
type Open = { what: 'add' } | { what: 'edit' | 'remove'; bond: Bond; file?: RecordFile };

const inForce = (b: Bond) => b.status === 'active' || b.status === 'ending';
/** CBP allows one continuous bond for each activity and importer number (19 CFR 113.12(b)). */
const twice = (bonds: Bond[]) => bonds.filter(inForce).some((a, i, all) => a.numberId && all.findIndex((b) => b.numberId === a.numberId && b.activity === a.activity) !== i);

export function ClientBonds({ client, role }: { client: Client; role: string }) {
  const records = useClientRecords(client.id, bondsApi);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <RecordSection title="Customs bonds" about="A continuous bond renews every year by itself, until it is terminated. These are your own notes: CBP's record decides." what="bonds" records={records}>
        {(bonds) => (
          <>
            {bonds.length === 0 && <p className="text-[13px]">None on file.</p>}
            {bonds.length > 0 && bonds.every((b) => b.status === 'ended') && <p className="mb-4 rounded-lg bg-urgent-tint px-3 py-2 text-[13px] text-urgent">None of these can be used now.</p>}
            {twice(bonds) && <p className="mb-4 rounded-lg bg-soon-tint px-3 py-2 text-[13px]">Two continuous bonds here are for the same importer number and purpose. CBP allows one at a time, so check which one it has.</p>}
            <ul className="divide-y divide-border/70">
              {bonds.map((b) => <BondRow key={b.id} client={client} bond={b} role={role} onOpen={setOpen} />)}
            </ul>
            {can(role).canEdit && (client.numbers.length > 0
              ? <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setOpen({ what: 'add' })}><Plus aria-hidden />Add a bond</Button>
              : <p className="mt-2 text-[12.5px] text-muted-foreground">A bond is for one importer number. Add the number above and save it first.</p>)}
          </>
        )}
      </RecordSection>
      {open?.what === 'add' && <BondDialog client={client} onClose={close} />}
      {open?.what === 'edit' && <BondDialog client={client} bond={open.bond} onClose={close} />}
      {open?.what === 'remove' && <RemoveDialog clientId={client.id} api={bondsApi} id={open.bond.id} file={open.file} title="Remove this bond?" about="Only for one added by mistake. If it was terminated, edit it and enter the date instead." onClose={close} />}
    </>
  );
}

function BondRow({ client, bond: b, role, onOpen }: { client: Client; bond: Bond; role: string; onOpen: (open: Open) => void }) {
  const { canEdit, isAdmin } = can(role);
  const { tone, words } = STATUS[b.status];
  const number = client.numbers.find((n) => n.id === b.numberId)?.number;
  const title = `${dollars(b.amount)} ${b.type === 'CONTINUOUS' ? 'continuous' : 'single transaction'}`;
  const about = `the ${title} bond from ${day(b.effectiveOn)}`;
  const least = lowest(b.type, b.activity);
  const line = 'mt-0.5 break-words text-[12.5px] text-muted-foreground';
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="break-words text-[13px] font-medium">{title}</p>
          <p className={line}>{ACTIVITIES[b.activity]}, {number ? <>for <span className="font-mono">{number}</span></> : b.numberId === null ? 'its importer number was removed from this client' : 'for a number added since you opened this page'}</p>
          <p className={line}>Surety {b.suretyCode}{b.bondNumber && `, bond ${b.bondNumber}`}, from {day(b.effectiveOn)}{b.status === 'upcoming' && b.terminatedOn && ` to ${day(b.terminatedOn)}`}</p>
          {b.usedFor && <p className={line}>Used for {b.usedFor}</p>}
          {b.status !== 'ended' && least && b.amount < least && <p className="mt-0.5 text-[12.5px] text-soon">CBP's usual lowest amount for this kind is {dollars(least)}.</p>}
        </div>
        <StatusPill tone={tone}>{words(b)}</StatusPill>
      </div>
      <RecordFiles clientId={client.id} api={bondsApi} id={b.id} files={b.files} role={role} none="No copy of the bond added yet." onRemove={(file) => onOpen({ what: 'remove', bond: b, file })} />
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-x-1 gap-y-1 -ml-2">
          <AddFile clientId={client.id} api={bondsApi} id={b.id} about={about} />
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Edit ${about}`} onClick={() => onOpen({ what: 'edit', bond: b })}><Pencil aria-hidden />Edit</Button>
          {isAdmin && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Remove ${about}`} onClick={() => onOpen({ what: 'remove', bond: b })}>Remove</Button>}
        </div>
      )}
    </li>
  );
}
