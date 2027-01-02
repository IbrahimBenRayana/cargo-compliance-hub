/** One client on one page, for adding and for changing. */
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Archive, ArrowLeft, Plus, Trash2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { PAYMENT_TYPE_CODES } from '@/data/abiEnums';
import { COUNTRIES } from '@/data/geo';
import { useCurrentUser } from '@/hooks/useAuth';
import { useArchiveClient, useSaveClient } from '@/hooks/useClients';
import type { Client } from '@/types/client';
import { StatementPayment } from './StatementPayment';
import { draftOf as draftWith, FINISH_DATE, inputOf, newContact, newNumber, numberKind, sameDraft, unfinishedDate, type ClientDraft, type ContactRow, type NumberRow } from './clientDraft';
import { PickField, Section, TextField } from './fields';

const LEGAL_FORMS = [
  { value: 'CORPORATION', label: 'Corporation' }, { value: 'LLC', label: 'LLC' }, { value: 'PARTNERSHIP', label: 'Partnership' },
  { value: 'SOLE_PROPRIETOR', label: 'Sole proprietor' }, { value: 'INDIVIDUAL', label: 'Individual' }, { value: 'OTHER', label: 'Other' },
];
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];

interface Refusal { message: string; code?: string; client?: { id: string; name: string } }
type Errors = Record<string, string>;

function Remove({ what, onClick }: { what: string; onClick: () => void }) {
  return <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0 text-muted-foreground" aria-label={`Remove ${what}`} onClick={onClick}><Trash2 aria-hidden /></Button>;
}

/** Server errors name a field by its place in what was sent; here they are named by the row on screen. */
function errorsByRow(body: any, rows: { numbers: string[]; contacts: string[] }): Errors {
  const found: Errors = {};
  if (body?.code === 'NUMBER_TAKEN') found[`${rows.numbers[body.index]}.number`] = `${body.client.name} already has this number.`;
  for (const { field, message } of body?.issues ?? []) {
    const [list, index, part] = String(field).replace(/^client\./, '').split('.');
    const name = list === 'numbers' || list === 'contacts' ? `${rows[list][+index]}.${part}` : list;
    found[name] ??= message;
  }
  return found;
}

/** What was typed and not saved when the page was left. In memory only, for this user. */
interface Kept { draft: ClientDraft; saved?: Client; newId: string }

/** `nav` stands under the name. `hidden`: another view of the client is open; what was typed stays, and `onShow` brings the boxes back. */
export function ClientForm({ client, canEdit, userId, reload, nav, hidden, onShow }: { client?: Client; canEdit: boolean; userId?: string; reload?: () => Promise<Client | undefined>; nav?: React.ReactNode; hidden?: boolean; onShow?: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: user } = useCurrentUser();
  const statements = !!user?.features?.cbpStatements;
  // The payer unit number lets CBP debit the payer's account: only an owner or admin changes it.
  const maySetPun = canEdit && (user?.role === 'owner' || user?.role === 'admin');
  const draftOf = (c?: Client) => draftWith(c, statements);
  const keptAs = ['client-draft', userId, client?.id ?? 'new'];
  const [kept, setKept] = useState(() => (canEdit ? queryClient.getQueryData<Kept>(keptAs) : undefined));
  const [saved, setSaved] = useState(kept ? kept.saved : client);
  const [draft, setDraft] = useState(() => kept?.draft ?? draftOf(client));
  const [newId, setNewId] = useState(() => kept?.newId ?? crypto.randomUUID());
  const [errors, setErrors] = useState<Errors>({});
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const save = useSaveClient();
  const archive = useArchiveClient();
  const refusalBox = useRef<HTMLDivElement>(null);
  const start = useRef<ClientDraft>();
  start.current ??= kept ? draftOf(kept.saved) : draft;
  const dirty = !sameDraft(draft, start.current);
  const left = useRef(false);
  const saving = useRef(false);
  const unsaved = useRef<Kept | null>(null);
  unsaved.current = dirty && canEdit ? { draft, saved, newId } : null;

  const show = (next?: Client) => {
    start.current = draftOf(next);
    unsaved.current = null;
    setKept(undefined);
    setSaved(next); setDraft(start.current); setErrors({}); setRefusal(null);
  };
  // A newer version from the server replaces what is on screen, but never what somebody is typing.
  useEffect(() => {
    if (client && saved && client.version > saved.version && !dirty && !save.isPending) show(client);
  }, [client]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!dirty || !canEdit) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, canEdit]);
  // Following a link inside the app loses nothing: it is all there on the way back.
  useEffect(() => {
    queryClient.setQueryDefaults(['client-draft'], { gcTime: Infinity });
    // Taken out by the form that shows it.
    queryClient.removeQueries({ queryKey: keptAs });
    left.current = false;
    return () => {
      left.current = true;
      // While it is being saved, onSave decides: kept only if the save fails.
      if (unsaved.current && !saving.current) queryClient.setQueryData(keptAs, unsaved.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (refusal) refusalBox.current?.focus(); }, [refusal]);

  const set = (change: Partial<ClientDraft>) => setDraft((d) => ({ ...d, ...change }));
  const text = (name: Exclude<keyof ClientDraft, 'numbers' | 'contacts' | 'nonResident' | 'pay'>) => ({ value: draft[name], onChange: (v: string) => set({ [name]: v }), error: errors[name] });
  const setNumber = (key: string, change: Partial<NumberRow>) => setDraft((d) => ({ ...d, numbers: d.numbers.map((n) => (n.key === key ? { ...n, ...change } : change.isMain ? { ...n, isMain: false } : n)) }));
  const removeNumber = (key: string) => setDraft((d) => {
    const left = d.numbers.filter((n) => n.key !== key);
    return { ...d, numbers: left.some((n) => n.isMain) ? left : left.map((n, i) => ({ ...n, isMain: i === 0 })) };
  });
  const setContact = (key: string, change: Partial<ContactRow>) => setDraft((d) => ({ ...d, contacts: d.contacts.map((c) => (c.key === key ? { ...c, ...change } : c)) }));

  const onSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const { input, rows } = inputOf(draft);
    setErrors({}); setRefusal(null);
    if (unfinishedDate(e.currentTarget as HTMLFormElement)) { onShow?.(); return setRefusal({ message: FINISH_DATE }); }
    saving.current = true;
    try {
      const next = await save.mutateAsync({ saved, newId, input });
      show(next);
      toast.success(saved ? 'Client saved.' : `${next.name} added.`);
      if (!saved && !left.current) navigate(`/clients/${next.id}`, { replace: true });
    } catch (err: any) {
      if (left.current) {
        queryClient.setQueryData<Kept>(keptAs, { draft, saved, newId });
        toast.error(`${draft.name.trim() || 'The client'} was not saved. Open ${saved ? 'the client' : 'New client'} again to go on: what you typed is still there.`);
        return;
      }
      onShow?.(); // what is wrong is said next to its box
      setErrors(errorsByRow(err?.body, rows));
      setRefusal({
        message: err?.body?.code === 'INVALID' ? 'Not saved. Check the fields marked below.' : err?.body?.error || 'Not saved. Check your connection and try again.',
        code: err?.body?.code, client: err?.body?.client,
      });
    } finally {
      saving.current = false;
    }
  };
  const onReload = async () => {
    try {
      const next = await reload!();
      if (next) show(next);
    } catch {
      toast.error('We could not load the latest version. Your changes are still here.');
    }
  };
  const onArchive = async (on: boolean) => {
    try {
      const next = await archive.mutateAsync({ id: saved!.id, archive: on });
      // Anything typed stays. When somebody else saved in between, the old version stays too, so saving over it is refused.
      setSaved((s) => s && { ...s, version: next.version === s.version + 1 ? next.version : s.version, archivedAt: next.archivedAt });
      toast.success(on ? 'Client archived. It stays in your records.' : 'Client restored.');
    } catch {
      toast.error(on ? 'The client was not archived.' : 'The client was not restored.');
    }
  };

  const archived = !!saved?.archivedAt;
  const submit = <Button type="submit" size="sm" disabled={save.isPending || archive.isPending || (!!saved && !dirty)}>{save.isPending ? 'Saving…' : saved ? 'Save changes' : 'Add client'}</Button>;
  return (
    <form onSubmit={onSave} noValidate aria-label={saved ? 'Client' : 'New client'} className="mx-auto flex max-w-[1080px] flex-col gap-5 -mx-2 sm:mx-auto sm:w-full">
      <header>
        <Link to="/clients" className="inline-flex items-center gap-1 text-[13px] text-muted-foreground outline-none can-hover:hover:text-foreground focus-visible:underline"><ArrowLeft className="h-3.5 w-3.5" aria-hidden />Clients</Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <h1 className="min-w-0 break-words text-[24px] font-semibold leading-8 tracking-[-0.015em]">
            {saved?.name ?? 'New client'}
            {archived && <span className="ml-2 inline-block rounded-md bg-muted px-1.5 py-px align-middle text-[12px] font-medium tracking-normal text-muted-foreground">Archived</span>}
          </h1>
          {canEdit && (
            <div className="flex gap-2">
              {saved && <Button type="button" size="sm" variant="outline" disabled={archive.isPending || save.isPending} onClick={() => onArchive(!archived)}><Archive aria-hidden />{archived ? 'Restore' : 'Archive'}</Button>}
              {(!hidden || dirty) && submit}
            </div>
          )}
        </div>
        {nav}
      </header>

      {refusal && (
        <div ref={refusalBox} role="alert" tabIndex={-1} className="scroll-mt-24 rounded-lg bg-urgent-tint px-4 py-3 text-[13px] text-urgent outline-none">
          {refusal.message}
          {refusal.client && <> <Link to={`/clients/${refusal.client.id}`} className="font-medium underline underline-offset-2">Open {refusal.client.name}</Link></>}
          {refusal.code === 'STALE_VERSION' && reload && (
            <> <button type="button" className="font-medium underline underline-offset-2" onClick={onReload}>Drop my changes and show the latest</button></>
          )}
        </div>
      )}

      {kept && !refusal && (
        <div role="status" className="rounded-lg bg-muted px-4 py-3 text-[13px]">
          These are your unsaved changes from before. <button type="button" className="font-medium underline underline-offset-2" onClick={() => { show(client); setNewId(crypto.randomUUID()); }}>Drop them</button>
        </div>
      )}

      {/* A viewer reads the same page with the boxes off. */}
      <fieldset hidden={hidden} disabled={!canEdit || save.isPending} className="min-w-0 rounded-xl border border-border/70 bg-card shadow-card">
        <Section title="Company">
          <div className="grid gap-4 sm:grid-cols-6">
            <TextField label="Name" required className="sm:col-span-4" {...text('name')} />
            <PickField label="Legal form" className="sm:col-span-2" options={LEGAL_FORMS} {...text('legalForm')} />
            <TextField label="Street address" className="sm:col-span-6" {...text('address1')} />
            <TextField label="Address line 2" className="sm:col-span-6" {...text('address2')} />
            <TextField label="City" className="sm:col-span-2" {...text('city')} />
            <TextField label="State or province" className="sm:col-span-2" {...text('state')} />
            <TextField label="Postal code" className="sm:col-span-2" {...text('postalCode')} />
            <PickField label="Country" className="sm:col-span-3" options={COUNTRIES} {...text('country')} />
          </div>
        </Section>

        <Section title="Importer numbers" about="Each number belongs to one client. The main one is used first.">
          <ul className="space-y-4">
            {draft.numbers.map((n, i) => {
              const kind = numberKind(n.number, draft.legalForm);
              return (
                <li key={n.key} className="flex items-start gap-2">
                  <div className="grid min-w-0 flex-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                    <TextField label="Importer number" mono value={n.number} onChange={(number) => setNumber(n.key, { number })} error={errors[`${n.key}.number`]} hint={kind ?? (n.number && !/^\s*\d{9}\s*$/.test(n.number) ? undefined : 'EIN or Social Security number with dashes, or CBP-assigned number')} />
                    <TextField label="Name on file with CBP" value={n.nameOnFile} onChange={(nameOnFile) => setNumber(n.key, { nameOnFile })} error={errors[`${n.key}.nameOnFile`]} />
                    {draft.numbers.length > 1 && (
                      <label className="flex items-center gap-2 text-[13px] sm:col-span-2">
                        <input type="radio" name="main-number" checked={n.isMain} onChange={() => setNumber(n.key, { isMain: true })} className="h-4 w-4 accent-primary" />
                        Main number
                      </label>
                    )}
                  </div>
                  {canEdit && <div className="pt-6"><Remove what={`importer number ${i + 1}`} onClick={() => removeNumber(n.key)} /></div>}
                </li>
              );
            })}
          </ul>
          {draft.numbers.length === 0 && !canEdit && <p className="text-[13px] text-muted-foreground">None on file.</p>}
          {canEdit && <Button type="button" variant="outline" size="sm" className={draft.numbers.length > 0 ? 'mt-4' : ''} onClick={() => setDraft((d) => ({ ...d, numbers: [...d.numbers, newNumber(d.numbers.length === 0)] }))}><Plus aria-hidden />Add a number</Button>}
        </Section>

        <Section title="Contacts" about="The first one shows in your client list.">
          <ul className="space-y-4">
            {draft.contacts.map((c, i) => (
              <li key={c.key} className="flex items-start gap-2">
                <div className="grid min-w-0 flex-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                  {([['name', 'Contact name'], ['role', 'Role'], ['email', 'Email'], ['phone', 'Phone']] as const).map(([part, label]) => (
                    <TextField key={part} label={label} type={part === 'email' ? 'email' : part === 'phone' ? 'tel' : 'text'} value={c[part]} onChange={(v) => setContact(c.key, { [part]: v })} error={errors[`${c.key}.${part}`]} />
                  ))}
                </div>
                {canEdit && <div className="pt-6"><Remove what={`contact ${c.name || i + 1}`} onClick={() => setDraft((d) => ({ ...d, contacts: d.contacts.filter((x) => x.key !== c.key) }))} /></div>}
              </li>
            ))}
          </ul>
          {draft.contacts.length === 0 && !canEdit && <p className="text-[13px] text-muted-foreground">None on file.</p>}
          {canEdit && <Button type="button" variant="outline" size="sm" className={draft.contacts.length > 0 ? 'mt-4' : ''} onClick={() => setDraft((d) => ({ ...d, contacts: [...d.contacts, newContact()] }))}><Plus aria-hidden />Add a contact</Button>}
        </Section>

        <Section title="Customs details" about="For your own records. Nothing here goes to CBP.">
          <div className="grid gap-4 sm:grid-cols-6">
            <div className="sm:col-span-6">
              <label className="flex w-fit items-center gap-2 text-[13px]">
                <Checkbox className="rounded-[4px]" checked={draft.nonResident} onCheckedChange={(v) => set({ nonResident: v === true })} />
                Not established in the United States
              </label>
            </div>
            {draft.nonResident && <TextField label="Resident agent" className="sm:col-span-6" hint="Name and U.S. address of who accepts legal papers for this client." {...text('residentAgent')} />}
            <PickField label="Duty payment" className="sm:col-span-4" options={PAYMENT_TYPE_CODES} {...text('paymentType')} />
            <TextField
              label="Payer unit number" mono className="sm:col-span-2" disabled={!maySetPun} {...text('payerUnitNumber')}
              hint={!maySetPun ? 'Only an owner or admin changes it.' : draft.payerUnitNumber.startsWith('•') ? 'Type a new one to change it.' : '6 digits, from CBP'}
            />
            <PickField label="CBP Form 5106 on file" className="sm:col-span-3" empty="Not checked" options={YES_NO} value={draft.form5106} onChange={(v) => set({ form5106: v as ClientDraft['form5106'] })} error={errors.form5106OnFile} />
            {draft.form5106 === 'yes' && <TextField label="Form 5106 date" type="date" className="sm:col-span-3" {...text('form5106Date')} />}
            {draft.pay && <StatementPayment pay={draft.pay} onChange={(change) => setDraft((d) => ({ ...d, pay: { ...d.pay!, ...change } }))} errors={errors} />}
          </div>
        </Section>

        <Section title="Notes" about="Only your team sees these.">
          <Textarea aria-label="Notes" rows={4} maxLength={4000} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} className="text-base md:text-[13px]" />
          {errors.notes && <p className="mt-1 text-[12.5px] text-urgent">{errors.notes}</p>}
        </Section>
      </fieldset>
      {/* The page is long: no need to go back up to save. */}
      {canEdit && !hidden && <div className="flex justify-end">{submit}</div>}
    </form>
  );
}
