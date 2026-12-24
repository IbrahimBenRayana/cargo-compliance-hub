import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { adminApi } from '@/api/client';

const pad = (n: number) => String(n).padStart(7, '0');
const digits = (v: string) => v.replace(/\D/g, '').slice(0, 7);

/**
 * A client's entry number blocks in /admin. Added right away with their own
 * button, under the filer code already saved for the client. The server applies
 * the same rules as the client's own Settings and refuses overlaps.
 */
export function EntryBlocksSection({ orgId, savedCode, codeEdited }: { orgId: string; savedCode: string | null; codeEdited: boolean }) {
  const queryClient = useQueryClient();
  const queryKey = ['admin', 'entry-blocks', orgId];
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const blocks = useQuery({ queryKey, queryFn: () => adminApi.listEntryBlocks(orgId) });

  const add = useMutation({
    mutationFn: () => adminApi.createEntryBlock(orgId, { filerCode: savedCode!, rangeStart: Number(start), rangeEnd: Number(end) }),
    onSuccess: () => {
      toast.success('Entry number block added');
      setStart('');
      setEnd('');
      queryClient.invalidateQueries({ queryKey });
    },
  });

  const backwards = start !== '' && end !== '' && Number(end) < Number(start);
  const valid = Number(start) >= 1 && Number(end) >= Number(start);
  const problem = backwards ? 'The last number must not be below the first.'
    : add.isError ? (add.error instanceof Error ? add.error.message : 'Could not add the block') : null;

  return (
    <div className="space-y-3 border-t border-border/70 pt-4">
      <h3 className="text-[13px] font-semibold">Entry number blocks</h3>
      {blocks.isError && <p className="text-[13px] text-urgent">Could not load the client&apos;s blocks.</p>}
      {!!blocks.data?.data.length && (
        <ul className="divide-y divide-border/60 text-[13px]">
          {blocks.data.data.map((b) => (
            <li key={b.id} className="flex flex-wrap justify-between gap-x-4 py-1.5">
              <span className="font-mono">{b.filerCode} {pad(b.rangeStart)} to {pad(b.rangeEnd)}</span>
              <span className="tabular-nums text-muted-foreground">
                {b.active ? `${b.remaining.toLocaleString('en-US')} left` : 'Inactive'}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!savedCode || codeEdited ? (
        <p className="text-[12px] text-muted-foreground">Save the filer code first, then add a block here.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="cbp-block-start">First number</Label>
              <Input id="cbp-block-start" inputMode="numeric" className="font-mono" placeholder="1000000" value={start} onChange={(e) => { add.reset(); setStart(digits(e.target.value)); }} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="cbp-block-end">Last number</Label>
              <Input id="cbp-block-end" inputMode="numeric" className="font-mono" placeholder="1999999" value={end} onChange={(e) => { add.reset(); setEnd(digits(e.target.value)); }} />
            </div>
            <Button type="button" variant="outline" onClick={() => add.mutate()} disabled={!valid || add.isPending}>
              {add.isPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
              Add block
            </Button>
          </div>
          {problem && <p role="alert" className="text-xs text-urgent">{problem}</p>}
          <p className="text-[12px] text-muted-foreground">
            The 7 digits between the filer code and the check digit. Use a range the client&apos;s other software will never use: we can&apos;t see numbers used elsewhere.
          </p>
        </>
      )}
    </div>
  );
}
