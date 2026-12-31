/**
 * ACE Air Manifest: house air waybills (docs/specs/air-ams-native.md).
 * Staff-only while AIR_AMS_NATIVE is 'staff'; the server answers 404 to
 * anyone outside the rollout, so this page is only reachable from /admin.
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Plane, Plus, Search } from '@/components/icons';
import { airManifestApi, type AirHouseListItem } from '@/api/client';
import { HouseAwbForm, emptyHouseAwb } from '@/components/air-manifest/HouseAwbForm';
import { AirStatusPill, HouseAwbDetail } from '@/components/air-manifest/HouseAwbDetail';
import { awbLabel } from '@/components/air-manifest/airStatus';

type Panel = { kind: 'new' } | { kind: 'bill'; bill: Pick<AirHouseListItem, 'id'> & Partial<AirHouseListItem> } | null;

export default function AirManifestPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [params] = useSearchParams();
  // The approval queue and its notices open one bill.
  const linked = params.get('bill');
  const [panel, setPanel] = useState<Panel>(linked ? { kind: 'bill', bill: { id: linked } } : null);
  const { data, isLoading, error } = useQuery({
    queryKey: ['air-manifest', 'list', search],
    queryFn: () => airManifestApi.list({ search: search.trim() || undefined }),
  });
  const create = useMutation({
    mutationFn: airManifestApi.create,
    onSuccess: ({ data: bill }) => {
      qc.invalidateQueries({ queryKey: ['air-manifest'] });
      setPanel({ kind: 'bill', bill });
    },
    onError: (err: Error & { body?: { error?: string; issues?: Array<{ field: string; message: string }> } }) =>
      toast.error(err.body?.issues?.[0] ? `${err.body.issues[0].field}: ${err.body.issues[0].message}` : err.body?.error ?? err.message),
  });
  const bills = data?.data ?? [];
  const shown = panel?.kind === 'bill' ? bills.find((b) => b.id === panel.bill.id) ?? (panel.bill.hawbNumber ? panel.bill as AirHouseListItem : undefined) : undefined;

  return (
    <div className="mx-auto flex max-w-[1360px] flex-col gap-5 pb-24 sm:pb-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-[24px] font-semibold leading-8 tracking-[-0.015em]">
            <Plane className="h-5 w-5 text-primary" aria-hidden />
            Air manifest
          </h1>
          <p className="mt-1 max-w-2xl text-[13px] text-muted-foreground">
            House air waybills filed to ACE Air Manifest under the client&apos;s own filer code. Staff preview: sends reach CBP&apos;s test
            environment only once CBP has assigned the air queues and originator.
          </p>
        </div>
        <Button onClick={() => setPanel({ kind: 'new' })}>
          <Plus className="mr-2 h-4 w-4" aria-hidden />
          New house AWB
        </Button>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">House air waybills</CardTitle>
          <CardDescription>Status follows CBP&apos;s answers: acceptance, rejections and holds arrive on the air queue.</CardDescription>
          <div className="relative mt-2 max-w-sm">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input aria-label="Search by master or house AWB" placeholder="Search master or house AWB" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8" />
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2" aria-busy="true" aria-label="Loading house air waybills">
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
            </div>
          ) : error ? (
            <p className="text-sm text-destructive">
              {(error as Error & { status?: number }).status === 404
                ? 'Air manifest filing is switched off on this server.'
                : 'House air waybills could not be loaded.'}
            </p>
          ) : bills.length === 0 ? (
            <div role="status" className="py-10 text-center">
              <p className="text-sm font-medium">{search ? 'No bills match this search' : 'No house air waybills yet'}</p>
              <p className="mt-1 text-sm text-muted-foreground">Create one to see the exact FRI CBP will receive before anything is sent.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Master AWB</TableHead>
                  <TableHead>House AWB</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Last CBP code</TableHead>
                  <TableHead className="hidden md:table-cell">Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bills.map((b) => (
                  <TableRow key={b.id} className="cursor-pointer" onClick={() => setPanel({ kind: 'bill', bill: b })}>
                    <TableCell className="font-mono text-sm">
                      <button type="button" className="text-left hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => setPanel({ kind: 'bill', bill: b })}>
                        {awbLabel(b)}
                      </button>
                    </TableCell>
                    <TableCell className="font-mono text-sm">{b.hawbNumber}</TableCell>
                    <TableCell><AirStatusPill status={b.status} /></TableCell>
                    <TableCell className="hidden font-mono text-xs sm:table-cell">{b.lastDisposition ?? '—'}</TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground md:table-cell">{formatDistanceToNow(new Date(b.updatedAt), { addSuffix: true })}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Sheet open={!!panel} onOpenChange={(o) => !o && setPanel(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle className="font-mono">
              {panel?.kind !== 'bill' ? 'New house AWB' : shown?.hawbNumber ? `${awbLabel(shown)} · ${shown.hawbNumber}` : 'House AWB'}
            </SheetTitle>
            <SheetDescription>
              {panel?.kind === 'bill' ? 'House air waybill' : 'Saved as a draft. Nothing reaches CBP until you send it.'}
            </SheetDescription>
          </SheetHeader>
          <div className="mt-6">
            {panel?.kind === 'new' && (
              <HouseAwbForm initial={emptyHouseAwb()} submitting={create.isPending} submitLabel="Save draft" onSubmit={(v) => create.mutate(v)} />
            )}
            {panel?.kind === 'bill' && <HouseAwbDetail key={panel.bill.id} id={panel.bill.id} />}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
