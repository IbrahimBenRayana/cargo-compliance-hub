/** Adding or correcting a saved firm. Every entry that names it later starts from this. */
import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { pgaApi } from '@/api/client';
import { PickField, TextField } from '@/components/clients/fields';
import { Shell } from '@/components/clients/RecordDialog';
import { COUNTRIES, US_STATES } from '@/data/geo';
import { shownAs } from '@/lib/openRecord';
import type { Firm, FirmInput, PgaPartyData } from '@/types/pga';

const TEXT = ['name', 'address1', 'address2', 'aptSuite', 'city', 'stateProvince', 'zip', 'country'] as const;
const NUMBERS = [
  { type: 'DUNS', label: 'DUNS number', hint: '9 digits.' },
  { type: 'FEI', label: 'FEI number', hint: "FDA's own number for a facility." },
  { type: 'FFR', label: 'Food facility registration', hint: '11 digits.' },
  { type: 'DEVICE_REG', label: 'Device registration' },
  { type: 'DRUG_REG', label: 'Drug registration' },
];
const CONTACT = ['contactName', 'phone', 'email'] as const;

type Draft = Record<string, string>;
export type FirmStart = { [K in keyof PgaPartyData]?: PgaPartyData[K] | null } & { contact?: Partial<Firm['contact']> };

const draftOf = (from: FirmStart): Draft => ({
  ...Object.fromEntries(TEXT.map((k) => [k, from[k] ?? ''])),
  ...Object.fromEntries(NUMBERS.map(({ type }) => [type, from.identifiers?.find((n) => n.type === type)?.value ?? ''])),
  contactName: from.contact?.name ?? '', phone: from.contact?.phone ?? '', email: from.contact?.email ?? '',
});
const inputOf = (d: Draft): FirmInput => ({
  ...(Object.fromEntries(TEXT.map((k) => [k, d[k].trim() || null])) as unknown as Omit<FirmInput, 'identifiers' | 'contact'>),
  name: d.name.trim(), country: d.country,
  // Blank ones too: the server names a wrong number by its place, and leaves the blank ones out.
  identifiers: NUMBERS.map(({ type }) => ({ type, value: d[type] })),
  contact: { name: d.contactName.trim() || null, phone: d.phone.trim() || null, email: d.email.trim() || null },
});
/** 'party.identifiers.1.value' is the second number; 'party.contact.name' is the contact's. */
function boxOf(field: string): string {
  const [, part, of] = field.split('.');
  if (part === 'identifiers') return NUMBERS[Number(of)]?.type ?? 'DUNS';
  return part === 'contact' ? (of === 'name' || !of ? 'contactName' : of) : part;
}

export function FirmDialog({ firm, from, onSaved, onClose }: { firm?: Firm; from?: FirmStart; onSaved: (firm: Firm) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(() => draftOf(firm ?? from ?? {}));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [refusal, setRefusal] = useState('');
  const newId = useRef(crypto.randomUUID());
  const queryClient = useQueryClient();
  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => (firm ? pgaApi.firms.update(firm.id, shownAs(firm), inputOf(draft)) : pgaApi.firms.add(newId.current, shownAs({ version: 1 }), inputOf(draft))),
    onSuccess: ({ party, sameNumber }) => {
      void queryClient.invalidateQueries({ queryKey: ['pga', 'firms'] });
      const twin = (sameNumber as { name: string }[] | undefined)?.[0];
      toast.success(twin ? `Firm saved. ${twin.name} is saved with the same number, so check that both are right.` : 'Firm saved.');
      onSaved(party);
      onClose();
    },
    onError: (err: { body?: { code?: string; error?: string; issues?: { field: string; message: string }[] } }) => {
      setErrors(Object.fromEntries((err.body?.issues ?? []).map((i) => [boxOf(i.field), i.message])));
      setRefusal(err.body?.code === 'INVALID' ? 'Not saved. Check the fields marked below.' : err.body?.error || 'Not saved. Check your connection and try again.');
    },
  });
  const text = (name: string) => ({ value: draft[name], onChange: (v: string) => setDraft((d) => ({ ...d, [name]: v })), error: errors[name] });
  const northAmerica = draft.country === 'US' || draft.country === 'CA';
  return (
    <Shell
      title={firm ? 'Edit firm' : 'Add a firm'} about="Saved for your organization, so you can choose it on other lines and entries."
      submit={firm ? 'Save changes' : 'Save and use'} refusal={refusal} onRefuse={setRefusal} busy={save.isPending} onClose={onClose}
      onSubmit={() => { setErrors({}); setRefusal(''); save.mutate(); }}
    >
      <TextField label="Name" required className="sm:col-span-2" {...text('name')} />
      <PickField label="Country" required empty="Choose" options={COUNTRIES} className="sm:col-span-2" {...text('country')} />
      <TextField label="Street address" className="sm:col-span-2" {...text('address1')} />
      <TextField label="Address line 2" {...text('address2')} />
      <TextField label="Suite or unit" {...text('aptSuite')} />
      <TextField label="City" {...text('city')} />
      {draft.country === 'US'
        ? <PickField label="State" required empty="Choose" options={US_STATES} {...text('stateProvince')} />
        : <TextField label="State or province" required={northAmerica} {...text('stateProvince')} />}
      <TextField label="Postal code" required={northAmerica} {...text('zip')} />
      <div className="border-t border-border/70 pt-3 sm:col-span-2">
        <h3 className="text-[13px] font-semibold">Numbers FDA knows it by</h3>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">Fill in the ones you have.</p>
      </div>
      {NUMBERS.map(({ type, label, hint }) => <TextField key={type} label={label} hint={hint} mono {...text(type)} />)}
      <div className="border-t border-border/70 pt-3 sm:col-span-2">
        <h3 className="text-[13px] font-semibold">Contact person</h3>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">FDA asks for one at the FDA importer, the FSVP importer, and whoever submits or transmits the Prior Notice.</p>
      </div>
      <TextField label="Contact name" {...text(CONTACT[0])} />
      <TextField label="Phone" type="tel" {...text(CONTACT[1])} />
      <TextField label="Email" type="email" className="sm:col-span-2" {...text(CONTACT[2])} />
    </Shell>
  );
}
