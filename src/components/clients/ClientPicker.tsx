/**
 * Whose filing this is. Choosing a client fills in what its file knows; the
 * form decides how (src/lib/clientFill.ts). Not shown to a broker that keeps no
 * client files.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronsUpDown } from '@/components/icons';
import { bondsApi, clientsApi } from '@/api/client';
import { canonicalIorNumber } from '@/components/abi-wizard/validators';
import { Button } from '@/components/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useClientSearch } from '@/hooks/useClients';
import { useCurrentUser } from '@/hooks/useAuth';
import { numberOn, type ClientFile, type FillReport } from '@/lib/clientFill';

interface Props {
  clientId: string | null | undefined;
  /** The number the filing is under now: the importer's, or the client's own when the broker is the importer. */
  number: string;
  /** The broker is the importer, so the number is this client's own or wrong. */
  asPrincipal?: boolean;
  /** The form takes nothing from the client's file. */
  plain?: boolean;
  /** Write the client into the form, as it is at that moment. `file` is null when no client is chosen any more. */
  onChoose: (file: ClientFile | null, before: ClientFile | null, numberId?: string) => FillReport | void;
}

const LINK = 'font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm';

export function ClientPicker(props: Props) {
  const { data: user } = useCurrentUser();
  return user?.features?.clientFiles ? <Picker {...props} /> : null;
}

function Picker({ clientId, number, asPrincipal, plain, onChoose }: Props) {
  const id = useId();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [marked, setMarked] = useState('');
  useEffect(() => { const wait = setTimeout(() => setSearch(typed.trim()), 200); return () => clearTimeout(wait); }, [typed]);
  const found = useClientSearch({ search, status: 'active', page: 1 });

  const fileQuery = (of: string) => ({
    queryKey: ['clients', of, 'for-filing'],
    queryFn: async (): Promise<ClientFile> => {
      const [{ client }, bonds] = await Promise.all([clientsApi.get(of), bondsApi.list(of)]);
      return { client, bonds };
    },
  });
  const chosen = useQuery({ ...fileQuery(clientId ?? ''), enabled: !!clientId, staleTime: 0 });
  const file = clientId ? chosen.data : undefined;

  // The form can change while a client loads: write into the form of that moment, and only the last one asked for.
  const latest = useRef({ onChoose, clientId });
  latest.current = { onChoose, clientId };
  const asked = useRef(0);
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  busyNow.current = busy;
  useEffect(() => () => {
    asked.current += 1;
    if (busyNow.current) toast.error('The client was not chosen: you left the step before it was loaded. Go back and choose it again.');
  }, []);
  // What it filled in is still there: the next client replaces it.
  const removed = useRef<ClientFile | null>(null);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);

  const choose = async (next: string, numberId?: string) => {
    const turn = ++asked.current;
    const last = latest.current.clientId;
    setOpen(false); setBusy(true); setSaid(null);
    try {
      const [to, before] = await Promise.all([
        queryClient.fetchQuery({ ...fileQuery(next), staleTime: 0 }),
        last ? (last !== next ? queryClient.fetchQuery(fileQuery(last)) : null) : removed.current,
      ]);
      if (asked.current !== turn) return;
      const report = latest.current.onChoose(to, before, numberId);
      removed.current = null;
      if (report) {
        setSaid({ text: [
          report.filled.length > 0 && `Filled in from the client's file: ${report.filled.join(', ')}.`,
          report.kept.length > 0 && `Left as it was, though the file says something else: ${report.kept.join(', ')}.`,
          report.emptied.length > 0 && `Emptied, because this client's file has none: ${report.emptied.join(', ')}.`,
          report.left.length > 0 && `Left out, because CBP cannot take it as it is on file: ${report.left.join(', ')}.`,
          report.filled.includes('consignee') && 'Change the consignee if the goods go to somebody else.',
        ].filter(Boolean).join(' ') || 'Everything already matches the client\'s file.' });
      }
    } catch {
      if (asked.current === turn) setSaid({ text: 'We could not load this client. Nothing was changed. Try again.', failed: true });
    } finally {
      if (asked.current === turn) setBusy(false);
    }
  };
  const clear = () => {
    asked.current += 1;
    setBusy(false); setSaid(null);
    removed.current = file ?? null;
    onChoose(null, file ?? null);
    document.getElementById(id)?.focus(); // the button pressed is gone
  };

  // Nothing to choose from: a broker without client files is not asked.
  if (!clientId && !typed && !search && !found.isPlaceholderData && (found.isPending || found.data?.counts.active === 0)) return null;

  const rows = found.data?.data ?? [];
  // The list comes from the server, so the marked one can be gone: then the first is, and Enter takes it.
  // Rows of an earlier search cannot be chosen: Enter would take one nobody asked for.
  const late = typed.trim() !== search || found.isPlaceholderData;
  const at = late ? '' : rows.some((c) => c.id === marked) ? marked : rows[0]?.id ?? '';
  const more = (found.data?.pagination.total ?? 0) - rows.length;
  const current = file && numberOn(file.client, number);
  const others = file && !plain ? file.client.numbers.filter((n) => n !== current) : [];
  const elsewhere = file && !current && canonicalIorNumber(number) !== null;

  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm font-medium">Client</Label>
      <div className="flex items-center gap-2 md:max-w-lg">
        <Popover open={open} onOpenChange={(on) => { setOpen(on); if (on) setTyped(''); }}>
          <PopoverTrigger asChild>
            <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} aria-busy={busy} aria-describedby={`${id}-about`}
              className="h-9 min-w-0 flex-1 justify-between px-3 font-normal hover:bg-muted/60 hover:text-foreground">
              <span className={clientId ? 'truncate' : 'truncate text-muted-foreground'}>
                {busy ? 'Loading…' : file ? file.client.name : !clientId ? 'Choose a client' : chosen.isError ? 'Client not loaded' : 'Loading…'}
              </span>
              <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[max(var(--radix-popover-trigger-width),24rem)] max-w-[calc(100vw-2rem)] p-0">
            <Command shouldFilter={false} value={at} onValueChange={setMarked}>
              <CommandInput aria-label="Search clients" placeholder="Name or importer number" value={typed} onValueChange={setTyped} />
              <CommandList className="max-h-[280px]">
                {rows.length > 0 && (
                  <CommandGroup>
                    {rows.map((c) => (
                      <CommandItem key={c.id} value={c.id} disabled={late} onSelect={() => choose(c.id)} className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate">{c.name}</span>
                        <span className="shrink-0 font-mono text-[12px] text-muted-foreground">{c.number ?? 'No number'}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
                {rows.length === 0 && (
                  <p role="status" className="px-3 py-6 text-center text-[13px] text-muted-foreground">
                    {found.isError ? 'We could not load your clients. Close this and try again.' : found.data && !found.isPlaceholderData ? 'No client found.' : 'Searching…'}
                  </p>
                )}
                {more > 0 && <p className="border-t px-3 py-2 text-[12px] text-muted-foreground">{more} more. Type to narrow the list.</p>}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {clientId && <Button type="button" variant="ghost" size="sm" onClick={clear}>Remove</Button>}
      </div>
      <p id={`${id}-about`} className="text-xs text-muted-foreground">
        {plain ? 'Puts it with this client\'s filings. Nothing is filled in, and CBP does not see it.' : clientId ? 'This filing keeps its own copy: later changes to the client\'s file do not change it.' : 'Fills in what the client\'s file knows. Nothing you typed is replaced. You can also go on without one.'}
      </p>
      <div role="status" className="space-y-1 text-[13px]">
        {said && <p className={said.failed ? 'text-urgent' : 'text-muted-foreground'}>{said.text}</p>}
        {elsewhere && !busy && (
          <p className="text-soon">The importer number on this filing is not on {file.client.name}&apos;s file. {asPrincipal ? 'Check the client and the number.' : 'That is right if you file under your own number. If not, check the client and the number.'}</p>
        )}
      </div>
      {others.length > 0 && !busy && (
        <p className="text-[13px] text-muted-foreground">
          {current ? 'Other importer numbers of this client: ' : 'Importer numbers of this client: '}
          {others.map((n, i) => <span key={n.id}>{i > 0 && ', '}<button type="button" className={LINK} onClick={() => choose(file!.client.id, n.id)}>use <span className="font-mono">{n.number}</span></button></span>)}
        </p>
      )}
    </div>
  );
}
