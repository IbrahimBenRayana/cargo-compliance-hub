/**
 * One house air waybill: what blocks sending (the engine's issues), the exact
 * CAMIR-Air lines that would go to CBP, the actions the bill's state allows,
 * and every message exchanged with CBP. Status moves on CBP's answers only.
 */
import { openedRecord, saveRecord } from '@/lib/openRecord';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Loader2 } from '@/components/icons';
import { cn } from '@/lib/utils';
import { airManifestApi, type AirHouseAction, type AirHouseDetail } from '@/api/client';
import { HouseAwbForm } from './HouseAwbForm';
import { AIR_STATUS, AMENDMENT_OPTIONS, FSQ_OPTIONS } from './airStatus';

const ACTION_LABEL: Record<AirHouseAction, string> = {
  FRI: 'Send to CBP',
  FRC: 'Send amendment',
  FRX: 'Cancel with CBP',
  FSQ: 'Ask CBP for status',
};

const fmt = (ts: string) => new Date(ts).toLocaleString();

export function AirStatusPill({ status }: { status: keyof typeof AIR_STATUS }) {
  const cfg = AIR_STATUS[status];
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium', cfg.className)}>
      <span className={cn('h-1.5 w-1.5 rounded-full', cfg.dot)} aria-hidden />
      {cfg.label}
    </span>
  );
}

function SendPanel({ detail, amendment, setAmendment }: { detail: AirHouseDetail; amendment: string; setAmendment: (code: string) => void }) {
  const qc = useQueryClient();
  const id = detail.data.id;
  const [fsqCode, setFsqCode] = useState(FSQ_OPTIONS[0].code);
  const blocked = detail.preview.issues.length > 0;

  const send = useMutation({
    mutationFn: (action: AirHouseAction) =>
      airManifestApi.send(id, {
        action,
        ...(action === 'FRC' || action === 'FRX' ? { amendment: { code: amendment } } : {}),
        ...(action === 'FSQ' ? { fsqCode } : {}),
      }),
    onSuccess: (out, action) => {
      if (out.transmissionStatus === 'UNKNOWN') toast.warning(`${action} sent; delivery is not confirmed yet. Do not resend until CBP answers.`);
      else toast.success(`${action} sent. The status updates when CBP answers.`);
    },
    onError: (err: Error & { body?: { error?: string } }) => toast.error(err.body?.error ?? err.message),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['air-manifest'] });
    },
  });

  if (detail.allowedActions.length === 0) {
    return <p className="text-sm text-muted-foreground">No action is open while this bill is {AIR_STATUS[detail.data.status].label.toLowerCase()}.</p>;
  }
  const needsReason = detail.allowedActions.some((a) => a === 'FRC' || a === 'FRX');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {needsReason && (
          <div className="space-y-1.5">
            <Label htmlFor="rfa" className="text-xs">Reason for amendment or cancel</Label>
            <select id="rfa" value={amendment} onChange={(e) => setAmendment(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
              {AMENDMENT_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
            </select>
          </div>
        )}
        {detail.allowedActions.includes('FSQ') && (
          <div className="space-y-1.5">
            <Label htmlFor="fsq" className="text-xs">Status question</Label>
            <select id="fsq" value={fsqCode} onChange={(e) => setFsqCode(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
              {FSQ_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
            </select>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {detail.allowedActions.map((action) => {
          const changesBill = action === 'FRI' || action === 'FRC';
          return (
            <Button
              key={action}
              size="sm"
              variant={action === 'FRX' ? 'outline' : action === 'FSQ' ? 'secondary' : 'default'}
              disabled={send.isPending || (changesBill && blocked)}
              onClick={() => send.mutate(action)}
            >
              {send.isPending && send.variables === action && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              {ACTION_LABEL[action]}
            </Button>
          );
        })}
      </div>
      {blocked && <p className="text-xs text-muted-foreground">Fix the issues above before sending a report.</p>}
    </div>
  );
}

export function HouseAwbDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [amendment, setAmendment] = useState(AMENDMENT_OPTIONS[0].code);
  const { data, isLoading, error } = useQuery({
    queryKey: ['air-manifest', 'detail', id],
    queryFn: () => airManifestApi.get(id),
    refetchInterval: (q) => (q.state.data?.data.status === 'SENT' || q.state.data?.data.status === 'CANCEL_SENT' ? 30_000 : false),
  });
  const save = useMutation({
    mutationFn: (v: Parameters<typeof airManifestApi.update>[1]) => saveRecord(id, (opened) => airManifestApi.update(id, { ...v, ...opened }), (saved) => saved?.data?.version),
    onSuccess: (saved) => {
      // Editing again right away starts from what was just saved.
      qc.setQueryData(['air-manifest', 'detail', id], saved);
      toast.success('Saved');
      setEditing(false);
      qc.invalidateQueries({ queryKey: ['air-manifest'] });
    },
    onError: (err: Error & { body?: { error?: string } }) => toast.error(err.body?.error ?? err.message),
  });

  if (isLoading) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-32 w-full" /></div>;
  if (error || !data) return <p className="text-sm text-destructive">This bill could not be loaded.</p>;
  const bill = data.data;
  const editable = ['DRAFT', 'REJECTED', 'SENT', 'WARNINGS', 'ON_FILE'].includes(bill.status);

  if (editing) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">Edit house AWB</h3>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Back</Button>
        </div>
        <HouseAwbForm
          initial={{ mawbPrefix: bill.mawbPrefix, mawbSerial: bill.mawbSerial, hawbNumber: bill.hawbNumber, payload: bill.payload }}
          keysLocked={bill.aceRecord}
          submitting={save.isPending}
          submitLabel="Save"
          onSubmit={(v) => save.mutate(bill.aceRecord ? { payload: v.payload } : v)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <AirStatusPill status={bill.status} />
        {/* No positive acknowledgement exists in CAMIR-Air: claim a record only once CBP has answered. */}
        {bill.aceRecord && (bill.status === 'ON_FILE' || bill.status === 'WARNINGS') && (
          <Badge variant="outline" className="text-[11px]">ACE holds a record</Badge>
        )}
        {bill.carrierDetail?.arrival && (
          <Badge variant="outline" className="font-mono text-[11px]">
            {bill.carrierDetail.arrival.carrier}{bill.carrierDetail.arrival.flight} · {bill.carrierDetail.arrival.date}
          </Badge>
        )}
        {editable && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { openedRecord(bill); setEditing(true); }}>Edit</Button>}
      </div>

      {bill.lastErrors && bill.lastErrors.length > 0 && (
        <section aria-labelledby="cbp-errors" className="space-y-1">
          <h3 id="cbp-errors" className="text-sm font-medium">CBP&apos;s last answer</h3>
          <ul className="space-y-0.5 text-sm">
            {bill.lastErrors.map((e, i) => <li key={i}><span className="font-mono">{e.code}</span> {e.text ?? ''}</li>)}
          </ul>
        </section>
      )}

      {data.preview.issues.length > 0 && (
        <section aria-labelledby="issues" className="space-y-1">
          <h3 id="issues" className="text-sm font-medium">Before this can be sent</h3>
          <ul className="space-y-0.5 text-sm">
            {data.preview.issues.map((i, n) => (
              <li key={n}>
                <span className="font-mono text-xs text-muted-foreground">{i.field}</span> {i.message}
                {i.cbpError && <span className="text-xs text-muted-foreground"> (CBP {i.cbpError})</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="actions" className="space-y-2">
        <h3 id="actions" className="text-sm font-medium">Actions</h3>
        <SendPanel detail={data} amendment={amendment} setAmendment={setAmendment} />
      </section>

      {data.preview.lines && (
        <section aria-labelledby="wire" className="space-y-1">
          <h3 id="wire" className="text-sm font-medium">{data.preview.action} as CBP will receive it</h3>
          <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">{data.preview.lines.map((l) => (l.startsWith('RFA/') ? `RFA/${amendment}` : l)).join('\n')}</pre>
          {data.preview.warnings.map((w, n) => <p key={n} className="text-xs text-amber-800 dark:text-amber-300">{w.message}</p>)}
        </section>
      )}

      <section aria-labelledby="history" className="space-y-2">
        <h3 id="history" className="text-sm font-medium">History</h3>
        {(bill.events ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
        ) : (
          <ol className="space-y-2 text-sm">
            {(bill.events ?? []).map((ev) => (
              <li key={ev.id} className="flex gap-3">
                <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{ev.kind}</span>
                <span className="flex-1">
                  {ev.code && <span className="font-mono text-xs">{ev.code} </span>}
                  {ev.description}
                  {ev.entryNumber && <span className="text-xs text-muted-foreground"> · entry {ev.entryType}-{ev.entryNumber}</span>}
                  {ev.pieces != null && <span className="text-xs text-muted-foreground"> · {ev.pieces} pcs</span>}
                </span>
                <time className="shrink-0 text-xs text-muted-foreground" dateTime={ev.createdAt}>{fmt(ev.createdAt)}</time>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
