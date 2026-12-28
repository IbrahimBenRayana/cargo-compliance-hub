/** Adding and correcting a supplier. The suggested manufacturer ID is never filled in by itself. */
import { useRef, useState } from 'react';
import { suppliersApi } from '@/api/client';
import { Button } from '@/components/ui/button';
import { COUNTRIES } from '@/data/geo';
import { useSuggestedMid } from '@/hooks/useClients';
import type { SeenSupplier, Supplier } from '@/types/client';
import { PickField, TextField } from './fields';
import { Shell } from './RecordDialog';
import { useRecordForm } from './recordForm';

const Mid = ({ children }: { children: string }) => <span className="break-all font-mono text-foreground">{children}</span>;

export function SupplierDialog({ clientId, supplier, from, onClose }: { clientId: string; supplier?: Supplier; from?: SeenSupplier; onClose: () => void }) {
  const known = supplier ?? from;
  const [draft, setDraft] = useState({
    name: known?.name ?? '', address: known?.address ?? '', city: known?.city ?? '', state: known?.state ?? '', postalCode: known?.postalCode ?? '',
    country: COUNTRIES.some((c) => c.value === known?.country) ? known!.country! : '', mid: supplier?.mid ?? '',
  });
  const { errors, shell } = useRecordForm({ clientId, api: suppliersApi, record: supplier, input: draft, done: supplier ? 'Supplier saved.' : 'Supplier added.', onClose });
  const { mid, postalCode, ...party } = draft;
  const { suggested, waiting, failed, retry } = useSuggestedMid(party);
  const complete = [party.name, party.address, party.city, party.country].every((v) => v.trim());
  const midField = useRef<HTMLDivElement>(null);
  const set = (name: keyof typeof draft) => (v: string) => setDraft((d) => ({ ...d, [name]: v }));
  const text = (name: keyof typeof draft) => ({ value: draft[name], onChange: set(name), error: errors[name] });
  const typed = mid.replace(/\s/g, '').toUpperCase();
  return (
    <Shell {...shell} title={supplier ? 'Edit supplier' : 'Add a supplier'} about="The firm that makes the goods, for your own records. It is not sent to CBP." submit={supplier ? 'Save changes' : 'Add'}>
      <TextField label="Name" required className="sm:col-span-2" {...text('name')} />
      <TextField label="Street" hint="Of the factory, with its number." className="sm:col-span-2" {...text('address')} />
      <TextField label="City" {...text('city')} />
      <TextField label="State or province" hint={draft.country === 'CA' ? 'A manufacturer ID in Canada starts with the province.' : undefined} {...text('state')} />
      <TextField label="Postal code" {...text('postalCode')} />
      <PickField label="Country" required empty="Choose" options={COUNTRIES} {...text('country')} />
      <div ref={midField} className="min-w-0 sm:col-span-2">
        <TextField label="Manufacturer ID (MID)" mono hint="Leave it empty if you do not have it." {...text('mid')} />
        <div className="mt-2 text-[12.5px] text-muted-foreground">
          <p aria-live="polite">{suggested
            ? <>By CBP's rule the name and address give <Mid>{suggested.mid}</Mid>.{suggested.other && <> Entries sent from here use <Mid>{suggested.other}</Mid> for this firm.</>} Words that only say what kind of firm it is can change this, so check it.</>
            : !complete ? 'We suggest one when the name, street, city and country are filled in.'
              : waiting ? 'Working out a suggestion…'
                : failed ? 'We could not work out a suggestion.'
                  : draft.country === 'CA' ? 'To suggest one we need the province, such as Ontario or ON, and English letters.'
                    : 'We cannot suggest one from this. The name, street and city have to be in English letters.'}</p>
          {failed && <Button type="button" variant="outline" size="sm" className="mt-2 text-foreground" onClick={retry}>Try again</Button>}
          {suggested && typed !== suggested.mid && <Button type="button" variant="outline" size="sm" className="mt-2 text-foreground" onClick={() => { set('mid')(suggested.mid); midField.current?.querySelector('input')?.focus(); }}>Use {suggested.mid}</Button>}
        </div>
      </div>
    </Shell>
  );
}
