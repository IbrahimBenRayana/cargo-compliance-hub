/**
 * FDA on one entry line: its data, or that FDA does not regulate the goods
 * (docs/specs/fda-pga.md, "Where FDA data enters the wizard"). CBP's own flags
 * are not here yet, so what we say about a tariff number is called our hint.
 */
import { useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { complianceApi, pgaApi, type ABIDocumentDraft } from '@/api/client';
import { Copy, Plus, ShieldCheck, Trash2 } from '@/components/icons';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import type { PgaDeclaration } from '@/types/pga';
import { FdaChip } from './FdaChip';
import { FdaCopyDialog } from './FdaCopyDialog';
import { FdaDataForm } from './FdaDataForm';
import { copyTo, errorsIn, linesOf, newDeclaration, toProduct, type DraftItem } from './lineData';
import { useFdaChoices, type Fda } from './useFda';

/** A line carries at most nine agency declarations (server schemas/abiDocument.ts). */
const MOST = 9;
const isFda = (d: PgaDeclaration) => d.agency === 'FDA';

export function FdaLinePanel({ draft, line, item, fda, onLines }: {
  draft: ABIDocumentDraft; line: number; item: DraftItem; fda: Fda;
  /** Changes any of the entry's lines, as they are at that moment. */
  onLines: (change: (item: DraftItem, line: number) => DraftItem) => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const all = item.pga ?? [];
  const mine = all.flatMap((d, at) => (isFda(d) ? [{ d, at }] : []));
  const withData = mine.filter(({ d }) => d.data);
  const [open, setOpen] = useState(false);
  const [startsFilled, setStartsFilled] = useState(true);
  const [copying, setCopying] = useState(false);
  const [kept, setKept] = useState('');
  const hts = item.htsNumber ?? '';
  const hint = useQuery({ queryKey: ['compliance', 'pga-lookup', hts], queryFn: () => complianceApi.pgaLookup(hts), enabled: hts.length === 10, staleTime: 5 * 60_000 }).data?.flags.find((f) => f.agency === 'FDA');
  const choices = useFdaChoices(open && withData.length > 0);

  const setMine = (change: (pga: PgaDeclaration[]) => PgaDeclaration[]) => onLines((it, l) => (l === line ? { ...it, pga: change(it.pga ?? []) } : it));
  const change = (at: number, to: (now: PgaDeclaration) => PgaDeclaration) => setMine((pga) => pga.map((d, i) => (i === at ? to(d) : d)));
  const add = () => { setStartsFilled(false); setOpen(true); setMine((pga) => [...pga.filter((d) => !(isFda(d) && d.disclaimer)), newDeclaration(draft, item)]); heading.current?.focus(); };
  const remove = (at?: number) => { setMine((pga) => pga.filter((d, i) => (at === undefined ? !isFda(d) : i !== at))); heading.current?.focus(); };
  const disclaim = () => { setMine((pga) => [...pga.filter((d) => !isFda(d)), { agency: 'FDA', disclaimer: 'A' }]); heading.current?.focus(); };
  // One shipment, one arrival.
  const arrival = (arrivalTime: string | undefined) => onLines((it) => (it.pga?.some((d) => isFda(d) && d.data) ? { ...it, pga: it.pga.map((d) => (isFda(d) && d.data ? { ...d, data: { ...d.data, arrivalTime } } : d)) } : it));

  const issues = fda.issues.filter((i) => i.line === line && mine.some((m) => m.at === i.declaration));
  const same = hts ? linesOf(draft).filter((l) => l.line !== line && l.item.htsNumber === hts) : [];
  const ready = withData.length > 0 && fda.state === 'checked' && errorsIn(issues).length === 0;
  const saveProduct = useMutation({
    networkMode: 'always',
    mutationFn: (d: PgaDeclaration) => pgaApi.products.add(crypto.randomUUID(), { editor: undefined }, toProduct(d, item)),
    onSuccess: (_saved, d) => { setKept(JSON.stringify(d)); void queryClient.invalidateQueries({ queryKey: ['pga', 'products'] }); toast.success('Product saved. We offer it on the next line with this HTS number.'); },
    onError: (err: { body?: { error?: string } }) => toast.error(err.body?.error || 'Not saved. Check your connection and try again.'),
  });

  return (
    <section aria-labelledby={`${id}-title`} className="border-t pt-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <h5 id={`${id}-title`} ref={heading} tabIndex={-1} className="flex items-center gap-1.5 rounded-sm text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /> FDA
        </h5>
        {mine.length > 0 && <span role="status"><FdaChip declarations={mine.map((m) => m.d)} issues={issues} state={fda.state} /></span>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {mine.length === 0 && hint && <Disclaim onConfirm={disclaim} />}
          {withData.length === 0 && <Button type="button" variant="ghost" size="sm" onClick={add}><Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Add FDA data</Button>}
          {mine.length > 0 && withData.length === 0 && <Button type="button" variant="ghost" size="sm" onClick={() => remove()}>Undo the disclaimer</Button>}
          {withData.length > 0 && <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => { setStartsFilled(true); setOpen(!open); }}>{open ? 'Close' : 'Open'}</Button>}
        </div>
      </div>
      {mine.length === 0 && hint && <p className="mt-1 text-xs text-muted-foreground"><span className="font-medium text-foreground">May be FDA-regulated</span> (our hint from the HTS number, not CBP&apos;s flag).</p>}
      {mine.length > 0 && withData.length === 0 && <p className="mt-1 text-xs text-muted-foreground">This entry will tell FDA that it does not regulate these goods.</p>}
      {mine.length > 0 && fda.state === 'failed' && (
        <p role="alert" className="mt-1 text-xs text-soon">We could not check this line. <button type="button" className="rounded-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={fda.retry}>Try again</button></p>
      )}
      {open && withData.length > 0 && (
        <div id={`${id}-body`} className="mt-3 space-y-4">
          {choices.isError && <p role="alert" className="text-xs text-urgent">Could not load FDA&apos;s choices. <button type="button" className="font-medium underline underline-offset-2" onClick={() => void choices.refetch()}>Try again</button></p>}
          {choices.isPending && <p role="status" className="text-xs text-muted-foreground">Loading FDA&apos;s choices</p>}
          {choices.data && withData.map(({ d, at }, n) => (
            <div key={at} className="border-t pt-3 sm:rounded-md sm:border sm:bg-background sm:p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="min-w-0 text-xs font-medium text-muted-foreground">{withData.length > 1 ? `Product ${n + 1} of ${withData.length}` : 'Data for FDA'}</p>
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-destructive" onClick={() => remove(at)}><Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden /> Remove</Button>
              </div>
              <FdaDataForm
                declaration={d} choices={choices.data} draft={draft} item={item} issues={issues.filter((i) => i.declaration === at)} startsFilled={startsFilled}
                onChange={(to) => change(at, to)} onArrival={arrival}
              />
              {ready && JSON.stringify(d) !== kept && <Button type="button" variant="outline" size="sm" className="mt-4 h-auto min-h-8 max-w-full whitespace-normal text-left" disabled={saveProduct.isPending} onClick={() => saveProduct.mutate(d)}>{saveProduct.isPending ? 'Saving…' : 'Save this product for next time'}</Button>}
            </div>
          ))}
          {withData.every(({ d }) => d.program) && <div className="flex flex-wrap gap-2">
            {all.length < MOST && <Button type="button" variant="ghost" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left" onClick={add}><Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Add another product on this line</Button>}
            {same.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left" onClick={() => setCopying(true)}><Copy className="mr-1 h-3.5 w-3.5" aria-hidden /> Copy to other lines</Button>}
          </div>}
        </div>
      )}
      {copying && <FdaCopyDialog line={line} targets={same} onClose={() => setCopying(false)} onCopy={(to) => onLines((it, l) => (to.includes(l) ? { ...it, pga: copyTo(item, it) } : it))} />}
    </section>
  );
}

function Disclaim({ onConfirm }: { onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button type="button" variant="ghost" size="sm">Not FDA-regulated</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Send FDA a disclaimer for this line?</AlertDialogTitle>
          <AlertDialogDescription>
            It says that FDA does not regulate these goods. CBP takes it only for a tariff number that it flagged for FDA. We cannot see CBP&apos;s flags yet, so check the number in ACE first: without a flag, CBP rejects the entry. If there is no flag, leave the line as it is.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Add the disclaimer</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
