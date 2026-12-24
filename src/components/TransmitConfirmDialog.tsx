import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Loader2, Send } from '@/components/icons';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { organizationApi, type OrgCbpIdentity } from '@/api/client';
import { FREE_PLAN_TEXT, useNoCharge } from '@/components/billing/noCharge';
import { TINT } from '@/components/dashboard/tones';
import { lateness, refOf } from '@/components/shipments/status';
import type { IsfChange } from '@/lib/isfAmendment';
import { cn } from '@/lib/utils';
import type { Filing } from '@/types/shipment';

const ENVIRONMENT = { PROD: 'CBP production', CERT: 'CBP certification (test)', NONE: 'No CBP connection is set up' } as const;
const DAMAGES = 'CBP may assess liquidated damages.';

/** The code CBP already holds the ISF under wins; otherwise the shipment's choice, then the organization's. */
function filerOf(f: Filing, cbp: OrgCbpIdentity): string {
  if (f.isfFilerCode) return f.isfFilerCode;
  return (f.isfFilerMode || cbp.isfFilerModeDefault) === 'CLIENT'
    ? cbp.filerCode ?? 'Your filer code (not set up yet)'
    : `${cbp.sigmaFilerCode} (MyCargoLens as ISF filer)`;
}

function lateNotice(filings: Filing[], now: number): { text: string; ack: string } | null {
  const late = filings.map((f) => lateness(f, now)).filter((l) => l !== null);
  if (late.length === 0) return null;
  if (filings.length === 1) {
    return {
      text: late[0] === 'late'
        ? `This ISF is late. ${DAMAGES}`
        : `This ISF may be late: its cutoff, estimated from the sailing date, has passed. ${DAMAGES}`,
      ack: `I know this ISF ${late[0] === 'late' ? 'is' : 'may be'} late. Send it anyway.`,
    };
  }
  const guessed = late.filter((l) => l === 'maybe').length;
  return {
    text: `${late.length} of these ${filings.length} ISFs ${late.length === 1 ? 'is past its' : 'are past their'} cutoff${guessed > 0 ? ` (${guessed} estimated from the sailing date)` : ''}. ${DAMAGES}`,
    ack: 'I know some of these are late. Send them anyway.',
  };
}

/**
 * Confirm before anything reaches CBP (audit FPR-11): what goes, who files it,
 * which CBP system gets it, whether it is late, and what it costs. One ISF or
 * many. `changes` makes it an amendment of an ISF CBP already holds.
 */
export function TransmitConfirmDialog({
  open, onOpenChange, filings, actionLabel, onConfirm, pending, changes,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filings: Filing[];
  actionLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  changes?: IsfChange[];
}) {
  const { data, isError, refetch } = useQuery({ queryKey: ['org', 'cbp'], queryFn: () => organizationApi.cbpIdentity(), enabled: open });
  const cbp = data?.cbp;
  const { noCharge, isLoading: costLoading } = useNoCharge();
  const ackId = useId();
  const [ack, setAck] = useState(false);
  useEffect(() => { if (open) setAck(false); }, [open]);

  const one = filings.length === 1 ? filings[0] : null;
  const late = changes ? null : lateNotice(filings, Date.now());
  const filers = cbp ? [...new Set(filings.map((f) => filerOf(f, cbp)))] : [];
  const toCbp = changes?.some((c) => c.toCbp) ?? false;
  const importers = [...new Set(filings.map((f) => f.importerName || 'No importer yet'))];

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{actionLabel}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-left text-sm">
              <p>This sends {one ? 'the filing' : `${filings.length} filings`} to U.S. Customs and Border Protection.</p>
              <dl className="grid grid-cols-[auto,minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-md border bg-muted/30 p-3">
                <dt className="text-muted-foreground">{one ? 'Bill' : 'Bills'}</dt>
                <dd className="font-mono">
                  <ul className={cn('break-words', !one && 'max-h-32 overflow-y-auto')} tabIndex={one ? undefined : 0}>
                    {filings.map((f) => <li key={f.id}>{refOf(f)}</li>)}
                  </ul>
                </dd>
                <dt className="text-muted-foreground">{importers.length === 1 ? 'Importer' : 'Importers'}</dt>
                <dd className="break-words">{importers.join(', ')}{one?.importerNumber ? ` · ${one.importerNumber}` : ''}</dd>
                <dt className="text-muted-foreground">Filed under</dt>
                <dd className="font-mono">{cbp ? filers.join(', ') : isError ? 'Could not look this up' : 'Checking'}</dd>
                <dt className="text-muted-foreground">Sent to</dt>
                <dd>{cbp ? ENVIRONMENT[cbp.environment] ?? 'CBP' : isError ? 'Could not look this up' : 'Checking'}</dd>
              </dl>
              {isError && !cbp && (
                <p role="alert">
                  We could not check who files this and where it goes, so it cannot be sent yet.{' '}
                  <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => refetch()}>Try again</button>
                </p>
              )}
              {changes && (
                <section aria-label="What changes" className="rounded-md border">
                  <p className="border-b px-3 py-2 font-medium text-foreground">{changes.length} {changes.length === 1 ? 'change' : 'changes'}</p>
                  <dl className="max-h-56 divide-y overflow-y-auto" tabIndex={0}>
                    {changes.map((c) => (
                      <div key={c.label} className="px-3 py-2">
                        <dt className="font-medium text-foreground">{c.label}</dt>
                        <dd className="break-words"><span className="text-muted-foreground">Was </span><span>{c.from || 'Empty'}</span></dd>
                        <dd className="break-words"><span className="text-muted-foreground">Now </span><span className="text-foreground">{c.to || 'Removed'}</span></dd>
                        {!c.toCbp && toCbp && <dd className="text-xs text-muted-foreground">Kept on this shipment. An ISF does not carry it.</dd>}
                      </div>
                    ))}
                  </dl>
                </section>
              )}
              {changes && !toCbp && <p className="font-medium text-foreground">An ISF does not carry any of these fields, so CBP would receive the same ISF again.</p>}
              {late && (
                <div className={cn('space-y-2.5 rounded-md p-3', TINT.urgent)}>
                  <p className="flex items-start gap-2 font-medium">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    <span>{late.text}</span>
                  </p>
                  <div className="flex items-start gap-2 text-foreground">
                    <Checkbox id={ackId} className="mt-0.5" checked={ack} onCheckedChange={(v) => setAck(v === true)} disabled={pending} />
                    <label htmlFor={ackId} className="cursor-pointer">{late.ack}</label>
                  </div>
                </div>
              )}
              {changes ? (
                <p className="text-xs text-muted-foreground">CBP keeps the version it accepted until it accepts this one. If CBP rejects this amendment, the accepted version stays on file.</p>
              ) : !costLoading && (
                <p className="text-xs text-muted-foreground">
                  {noCharge ? FREE_PLAN_TEXT : `${one ? 'The' : 'Each'} shipment is charged under your plan when CBP accepts it.`}
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={(e) => { e.preventDefault(); onConfirm(); }} disabled={pending || !cbp || (late !== null && !ack)}>
            {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="icon-send mr-2 h-4 w-4" />}
            Send to CBP
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
