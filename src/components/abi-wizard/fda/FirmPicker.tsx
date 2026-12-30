/** Who fills one role on the line: a saved firm, or one the entry already names, saved on the way. */
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { pgaApi } from '@/api/client';
import { ChevronsUpDown, Pencil, Plus, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { FdaPartyRef, Firm, PgaPartyData } from '@/types/pga';
import { HintLabel } from '../shared';
import { FirmDialog, type FirmStart } from './FirmDialog';
import type { EntryFirm } from './lineData';

const where = (p: { [K in keyof PgaPartyData]?: PgaPartyData[K] | null }) => [p.address1, p.city, p.stateProvince, p.country].filter(Boolean).join(', ');
const sameName = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

export function FirmPicker({ label, code, required, value, others, onEntry, problems, place, onPick, onEdited, onRemove }: {
  label: string; code: string; required?: boolean; value?: FdaPartyRef;
  /** The firms in the other roles of this line. */
  others: FdaPartyRef[];
  onEntry: EntryFirm[];
  problems: string[];
  /** Changes when this picker may have come to stand for another line. */
  place: string;
  onPick: (firm: Firm) => void;
  onEdited: (firm: Firm) => void;
  onRemove?: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<{ firm?: Firm; from?: FirmStart; at: unknown } | null>(null);
  // A new one for each place, none once the step is left: an answer that comes after that has nowhere to go.
  const here = useRef<unknown>();
  useEffect(() => { here.current = {}; return () => { here.current = undefined; }; }, [place]);
  useEffect(() => { const wait = setTimeout(() => setSearch(typed.trim()), 200); return () => clearTimeout(wait); }, [typed]);
  const saved = useQuery({ queryKey: ['pga', 'firms', search], queryFn: () => pgaApi.firms.search({ search: search || undefined }), enabled: open });

  const pick = (firm: Firm) => { setOpen(false); setTyped(''); onPick(firm); };
  const stillAt = (at: unknown) => {
    if (at !== undefined && here.current === at) return true;
    toast.error('The entry changed while this firm loaded, so it was not added. Choose it again.');
    return false;
  };
  /** Loads, then does what it found out, if this is still the same place. */
  const load = async (work: () => Promise<(at: unknown) => void>) => {
    const at = here.current;
    setOpen(false); setBusy(true);
    try { const then = await work(); if (stillAt(at)) then(at); } catch { toast.error('Could not load this firm. Check your connection and try again.'); } finally { setBusy(false); }
  };
  const byId = async (ref: FdaPartyRef): Promise<Firm | null> => {
    if (!ref.partyId) return null;
    try { return await pgaApi.firms.get(ref.partyId); } catch (err) { if ((err as { status?: number }).status === 404) return null; throw err; }
  };
  const copy = (ref: FdaPartyRef) => load(async () => { const firm = await byId(ref); return (at) => (firm ? pick(firm) : setDialog({ from: { ...ref.party, contact: ref.contact }, at })); });
  const edit = () => load(async () => { const firm = await byId(value!); return (at) => setDialog(firm ? { firm, at } : { from: { ...value!.party, contact: value!.contact }, at }); });
  /** One saved under this name is taken; otherwise what the entry says of it is the start of a new one. */
  const fromEntry = ({ firm }: EntryFirm) => load(async () => {
    const same = (await pgaApi.firms.search({ search: firm.name })).filter((f) => sameName(f.name, firm.name));
    return (at) => (same.length === 1 ? pick(same[0]) : setDialog({ from: firm, at }));
  });

  const lines = [...new Map(others.filter((o) => o.partyId !== value?.partyId).map((o) => [o.partyId ?? o.party.name, o])).values()];
  const named = onEntry.filter((f) => !lines.some((o) => sameName(o.party.name, f.firm.name)));
  const late = saved.isPending || typed.trim() !== search;
  // Offered once: not again under the firms of this line.
  const rows = late ? [] : (saved.data ?? []).filter((f) => typed || !lines.some((o) => o.partyId === f.id));
  const wrong = problems.length > 0;
  return (
    <div className="space-y-1.5">
      <HintLabel label={label} required={required} htmlFor={id} labelExtra={<span className="font-mono text-[11px] text-muted-foreground">{code}</span>} />
      <div className="flex flex-wrap items-stretch gap-1.5 sm:flex-nowrap">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id={id} type="button" variant="outline" role="combobox" aria-expanded={open} disabled={busy}
              aria-invalid={wrong || undefined} aria-describedby={wrong ? `${id}-error` : undefined}
              className={cn('h-auto min-h-9 min-w-0 flex-1 basis-full justify-between px-3 py-1.5 text-left font-normal sm:basis-0 hover:bg-muted/60 hover:text-foreground', !value && 'text-muted-foreground', wrong && 'border-urgent')}
            >
              {value ? (
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm">{value.party.name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">{where(value.party)}</span>
                </span>
              ) : <span className="truncate">{busy ? 'Loading' : 'Choose a firm'}</span>}
              <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[min(26rem,calc(100vw-2rem))] p-0" align="start">
            <Command shouldFilter={false}>
              <CommandInput value={typed} onValueChange={setTyped} placeholder="Search your saved firms" />
              <CommandList className="max-h-[320px]">
                {!typed && lines.length > 0 && (
                  <CommandGroup heading="Same as on this line">
                    {lines.map((o) => <CommandItem key={o.role} value={`line-${o.role}`} onSelect={() => copy(o)}><Row name={o.party.name} about={where(o.party)} /></CommandItem>)}
                  </CommandGroup>
                )}
                {!typed && named.length > 0 && (
                  <CommandGroup heading="Named on this entry">
                    {named.map((f) => <CommandItem key={f.as + f.firm.name} value={`entry-${f.as}`} onSelect={() => fromEntry(f)}><Row name={f.firm.name} about={`The ${f.as}`} /></CommandItem>)}
                  </CommandGroup>
                )}
                <CommandGroup heading="Saved firms">
                  {rows.map((f) => <CommandItem key={f.id} value={f.id} onSelect={() => pick(f)}><Row name={f.name} about={where(f)} /></CommandItem>)}
                  {rows.length === 0 && (
                    <p role="status" className="px-2 py-2 text-xs text-muted-foreground">
                      {saved.isError ? 'Could not load your saved firms.' : late ? 'Searching' : search ? `No saved firm matches “${search}”.` : saved.data?.length ? 'No other saved firms.' : 'No saved firms yet.'}
                    </p>
                  )}
                </CommandGroup>
                <CommandGroup>
                  <CommandItem value="add" onSelect={() => { setOpen(false); setDialog({ from: { name: typed.trim() }, at: here.current }); }}>
                    <Plus className="mr-2 h-3.5 w-3.5" aria-hidden /> Add a new firm
                  </CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {value && <Button type="button" variant="ghost" size="icon" className="h-auto min-h-9 w-9 shrink-0" disabled={busy} aria-label={`Edit ${value.party.name}`} onClick={edit}><Pencil className="h-3.5 w-3.5" aria-hidden /></Button>}
        {onRemove && <Button type="button" variant="ghost" size="icon" className="h-auto min-h-9 w-9 shrink-0" aria-label={`Remove ${label}`} onClick={onRemove}><X className="h-3.5 w-3.5" aria-hidden /></Button>}
      </div>
      {wrong && <ul id={`${id}-error`} className="space-y-0.5 text-xs text-urgent">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      {dialog && <FirmDialog firm={dialog.firm} from={dialog.from} onClose={() => setDialog(null)} onSaved={(firm) => { if (stillAt(dialog.at)) (dialog.firm ? onEdited : onPick)(firm); }} />}
    </div>
  );
}

function Row({ name, about }: { name: string; about: string }) {
  return <span className="flex min-w-0 flex-col"><span className="truncate">{name}</span><span className="truncate text-[11px] text-muted-foreground">{about}</span></span>;
}
