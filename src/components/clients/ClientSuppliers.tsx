/** Who makes a client's goods, and the manufacturer ID of each. */
import { useState } from 'react';
import { suppliersApi } from '@/api/client';
import { Pencil, Plus } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { COUNTRIES } from '@/data/geo';
import { useClientRecords, useSeenSuppliers } from '@/hooks/useClients';
import type { Client, SeenSupplier, Supplier } from '@/types/client';
import { can } from './recordForm';
import { RecordSection, RemoveDialog } from './RecordParts';
import { SupplierDialog } from './SupplierDialog';

type Open = { what: 'add'; from?: SeenSupplier } | { what: 'edit' | 'remove'; supplier: Supplier };
const FIRST = 5;
const LINE = 'mt-0.5 break-words text-[12.5px] text-muted-foreground';

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const count = (n: number, one: string, many: string) => (n > 0 ? `${n} ${n === 1 ? one : many}` : '');
const seenWords = (s: SeenSupplier) => `On ${[count(s.isfs, 'ISF', 'ISFs'), count(s.entries, 'entry', 'entries')].filter(Boolean).join(' and ')}, last on ${DAY.format(new Date(s.lastSeen))}`;
const where = (s: Pick<Supplier, 'address' | 'city' | 'state' | 'postalCode'> & { country: string | null }) =>
  [s.address, s.city, [s.state, s.postalCode].filter(Boolean).join(' '), COUNTRIES.find((c) => c.value === s.country)?.label ?? s.country].filter(Boolean).join(', ');

export function ClientSuppliers({ client, role }: { client: Client; role: string }) {
  const records = useClientRecords(client.id, suppliersApi);
  const seen = useSeenSuppliers(client.id);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const { canEdit } = can(role);
  return (
    <>
      <RecordSection title="Suppliers" about="Who makes the goods. A manufacturer ID (MID) names the maker, not the seller. We suggest one from the name and address: CBP's own list decides." what="suppliers" records={records}>
        {(suppliers) => (
          <>
            {suppliers.length === 0 && <p className="text-[13px]">None saved.</p>}
            <ul className="divide-y divide-border/70">
              {suppliers.map((s) => <SupplierRow key={s.id} supplier={s} seen={seen.data?.seen.find((x) => x.supplierIds.includes(s.id))} role={role} onOpen={setOpen} />)}
            </ul>
            {canEdit && <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setOpen({ what: 'add' })}><Plus aria-hidden />Add a supplier</Button>}
            {seen.isError && !seen.data && <p role="alert" className="mt-4 text-[12.5px]">We could not look through the past filings. <button type="button" className="font-medium underline underline-offset-2" onClick={() => seen.refetch()}>Try again</button></p>}
            <OnFilings seen={(seen.data?.seen ?? []).filter((s) => s.supplierIds.length === 0)} total={seen.data?.unsaved ?? 0} onAdd={canEdit ? (from) => setOpen({ what: 'add', from }) : undefined} />
          </>
        )}
      </RecordSection>
      {open?.what === 'add' && <SupplierDialog clientId={client.id} from={open.from} onClose={close} />}
      {open?.what === 'edit' && <SupplierDialog clientId={client.id} supplier={open.supplier} onClose={close} />}
      {open?.what === 'remove' && <RemoveDialog clientId={client.id} api={suppliersApi} id={open.supplier.id} title={`Remove ${open.supplier.name}?`} about="It is taken off this client's list. Past filings stay as they are." onClose={close} />}
    </>
  );
}

function SupplierRow({ supplier: s, seen, role, onOpen }: { supplier: Supplier; seen?: SeenSupplier; role: string; onOpen: (open: Open) => void }) {
  const { canEdit, isAdmin } = can(role);
  const differs = s.mid && s.suggested && s.mid !== s.suggested.mid && s.mid !== s.suggested.other;
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <p className="break-words text-[13px] font-medium">{s.name}</p>
      <p className={LINE}>{where(s)}</p>
      {s.mid
        ? <p className="mt-1 text-[12.5px]">Manufacturer ID <span className="break-all font-mono">{s.mid}</span></p>
        : <p className={LINE}>No manufacturer ID entered.{s.suggested && <> Suggested: <span className="break-all font-mono">{s.suggested.mid}</span>{s.suggested.other && <> (entries sent from here use <span className="break-all font-mono">{s.suggested.other}</span>)</>}</>}</p>}
      {differs && <p className="mt-0.5 text-[12.5px] text-soon">The name and address give <span className="break-all font-mono">{s.suggested!.mid}</span>. Check which one CBP has.</p>}
      {seen && <p className={LINE}>{seenWords(seen)}</p>}
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-1 -ml-2">
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Edit ${s.name}`} onClick={() => onOpen({ what: 'edit', supplier: s })}><Pencil aria-hidden />Edit</Button>
          {isAdmin && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Remove ${s.name}`} onClick={() => onOpen({ what: 'remove', supplier: s })}>Remove</Button>}
        </div>
      )}
    </li>
  );
}

function OnFilings({ seen, total, onAdd }: { seen: SeenSupplier[]; total: number; onAdd?: (s: SeenSupplier) => void }) {
  const [all, setAll] = useState(false);
  if (seen.length === 0) return null;
  return (
    <div className="mt-6">
      <h3 className="text-[13px] font-medium">On past filings, not saved here</h3>
      <ul className="mt-1 divide-y divide-border/70">
        {(all ? seen : seen.slice(0, FIRST)).map((s) => (
          <li key={s.name} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="break-words text-[13px]">{s.name}</p>
              {where(s) && <p className={LINE}>{where(s)}</p>}
              <p className={LINE}>{seenWords(s)}</p>
            </div>
            {onAdd && <Button type="button" variant="outline" size="sm" aria-label={`Add ${s.name}`} onClick={() => onAdd(s)}>Add</Button>}
          </li>
        ))}
      </ul>
      {!all && seen.length > FIRST && <Button type="button" variant="ghost" size="sm" className="-ml-2 h-8 px-2" onClick={() => setAll(true)}>{total > seen.length ? `Show the latest ${seen.length} of ${total}` : `Show all ${total}`}</Button>}
      {all && total > seen.length && <p className={LINE}>The latest {seen.length} of {total}. When you add one, the next takes its place.</p>}
    </div>
  );
}
