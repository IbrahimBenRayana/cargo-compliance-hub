import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2 } from '@/components/icons';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { organizationApi, type CtpatStatus, type OrgCbpIdentity } from '@/api/client';
import { FILL, TINT, type Tone } from '@/components/dashboard/tones';
import { formatDay } from '@/lib/calendarDay';
import { cn } from '@/lib/utils';
import { StatementPayerCard } from './StatementPayerCard';

const CTPAT_CHOICES: { value: CtpatStatus; label: string }[] = [
  { value: 'VALIDATED', label: 'Yes, validated (Tier 2 or 3)' },
  { value: 'CERTIFIED', label: 'Certified, validation pending' },
  { value: 'NONE', label: 'No' },
  { value: 'UNKNOWN', label: 'Not sure' },
];

const PANEL = 'overflow-hidden rounded-xl border border-border/70 bg-card shadow-card';
const LABEL = 'text-[12px] text-muted-foreground';
const VALUE = 'mt-0.5 text-[14px] font-medium';

function StatusPill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium', TINT[tone])}>
      <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', FILL[tone])} />
      {children}
    </span>
  );
}

function Approval({ on }: { on: string | null }) {
  if (!on) return <StatusPill tone="soon">Awaiting CBP approval</StatusPill>;
  return <StatusPill tone="done">Approved <span className="tabular-nums">{formatDay(on)}</span></StatusPill>;
}

/** How a company gets its CBP client rep to approve us. In-bond is approved on its own. */
function LetterSteps({ cbp, entries, inbond }: { cbp: OrgCbpIdentity; entries: boolean; inbond: boolean }) {
  const what = [entries && 'entries, or ISF under your own filer code', inbond && 'in-bonds'].filter(Boolean).join(', or ');
  const ask = [entries && 'entries and ISF', inbond && 'in-bond (QP/WP)'].filter(Boolean).join(', and ');
  return (
    <div className="rounded-lg bg-soon-tint px-4 py-3 text-[13px]">
      <h3 className="font-medium">To file {what}</h3>
      <ol className="mt-1.5 list-decimal space-y-1 pl-5">
        <li>Fill in CBP&apos;s ACE letter of intent and send it to your CBP client representative.</li>
        <li>
          Name MyCargoLens (Sigma Technology Partners, LLC) as your service provider. In question 7, give our filer
          code <span className="font-mono">{cbp.sigmaFilerCode}</span> and port code <span className="font-mono">{cbp.sigmaPortCode}</span>.
        </li>
        <li>Ask for approval for {ask}.{inbond && ' CBP approves in-bond separately, so name it.'}</li>
        {!cbp.filerCode && <li>If you have no filer code of your own, ask for one in the same letter.</li>}
        <li>Tell us when your representative confirms. We then record the approval here.</li>
      </ol>
      {entries && (
        <p className="mt-2">
          Until then, MyCargoLens can file your ISF as ISF filer under <span className="font-mono">{cbp.sigmaFilerCode}</span>.
        </p>
      )}
    </div>
  );
}

/**
 * The org's CBP identity (native go-live Phase 2): who files their ISF and
 * entries, and whether CBP has approved MyCargoLens as their service center,
 * and for in-bond. Filer code and approvals are set by MyCargoLens with the client; owners and
 * admins choose the default ISF filer.
 */
export function CbpIdentityCard({ canEdit }: { canEdit: boolean }) {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['org', 'cbp'],
    queryFn: () => organizationApi.cbpIdentity(),
  });
  const cbp = data?.cbp;
  const approved = !!cbp?.serviceCenterApprovedAt;
  const clientReady = !!cbp?.filerCode && approved;
  const inbondWaiting = cbp?.inbondApprovedAt === null;

  const setDefault = useMutation({
    mutationFn: (mode: 'SIGMA' | 'CLIENT') => organizationApi.setIsfFilerDefault(mode),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org', 'cbp'] });
      toast.success('Default ISF filer saved');
    },
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not save'),
  });

  const setCtpat = useMutation({
    mutationFn: (status: CtpatStatus) => organizationApi.setCtpatStatus(status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org', 'cbp'] });
      toast.success('CTPAT status saved');
    },
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not save'),
  });

  return (
    <div className="space-y-6">
      <section aria-labelledby="cbp-identity-title" className={PANEL}>
        <div className="px-5 py-3.5">
          <h2 id="cbp-identity-title" className="text-[14px] font-semibold">CBP identity</h2>
          <p className="text-[13px] text-muted-foreground">Who files your ISF and entries with US Customs and Border Protection.</p>
        </div>
        <div className="space-y-5 border-t border-border/70 px-5 py-4 text-[13px]">
          {isLoading || !cbp ? (
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Loading" />
          ) : (
            <>
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <div>
                  <dt className={LABEL}>Your filer code</dt>
                  <dd className={cn(VALUE, cbp.filerCode ? 'font-mono' : 'text-muted-foreground')}>{cbp.filerCode ?? 'Not assigned yet'}</dd>
                </div>
                <div>
                  <dt className={LABEL}>Entries, and ISF under your own code</dt>
                  <dd className="mt-1"><Approval on={cbp.serviceCenterApprovedAt} /></dd>
                </div>
                {cbp.inbondApprovedAt !== undefined && (
                  <div>
                    <dt className={LABEL}>In-bond</dt>
                    <dd className="mt-1"><Approval on={cbp.inbondApprovedAt} /></dd>
                  </div>
                )}
                <div>
                  <dt className={LABEL}>Connection</dt>
                  <dd className={VALUE}>{cbp.gateway === 'NATIVE' ? 'MyCargoLens ABI' : 'Not on MyCargoLens ABI yet'}</dd>
                </div>
              </dl>

              {(!approved || inbondWaiting) && <LetterSteps cbp={cbp} entries={!approved} inbond={inbondWaiting} />}

              <div>
                <h3 className="text-[13px] font-medium">Default ISF filer</h3>
                <RadioGroup
                  value={cbp.isfFilerModeDefault}
                  onValueChange={(v) => setDefault.mutate(v as 'SIGMA' | 'CLIENT')}
                  disabled={!canEdit || setDefault.isPending}
                  className="mt-1 gap-0 divide-y divide-border/60"
                >
                  <label className="flex cursor-pointer items-start gap-3 py-2.5">
                    <RadioGroupItem value="SIGMA" id="isf-sigma" className="mt-0.5" />
                    <span>
                      <Label htmlFor="isf-sigma" className="cursor-pointer text-[13px]">
                        MyCargoLens files as ISF filer (<span className="font-mono">{cbp.sigmaFilerCode}</span>)
                      </Label>
                      <span className="mt-0.5 block text-[12.5px] text-muted-foreground">No filer code of your own needed.</span>
                    </span>
                  </label>
                  <label className={cn('flex items-start gap-3 py-2.5', clientReady ? 'cursor-pointer' : 'opacity-60')}>
                    <RadioGroupItem value="CLIENT" id="isf-client" className="mt-0.5" disabled={!clientReady} />
                    <span>
                      <Label htmlFor="isf-client" className={cn('text-[13px]', clientReady && 'cursor-pointer')}>
                        We file under our own code{cbp.filerCode ? <> (<span className="font-mono">{cbp.filerCode}</span>)</> : ''}
                      </Label>
                      <span className="mt-0.5 block text-[12.5px] text-muted-foreground">
                        {clientReady ? 'Uses your filer code through our approved service-center queue.' : 'Available once your filer code is set up and CBP approves our queue.'}
                      </span>
                    </span>
                  </label>
                </RadioGroup>
                <p className="mt-1 text-[12px] text-muted-foreground">You can still choose per filing.</p>
              </div>

              <div>
                <h3 className="text-[13px] font-medium">CTPAT status</h3>
                <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                  Is your company in CTPAT? CBP checks this itself; your answer only lets us warn you before you send an
                  entry for a foreign importer of record. Certified counts until July 5, 2028, if you applied by
                  January 31, 2027.
                </p>
                <RadioGroup
                  value={cbp.ctpatStatus}
                  onValueChange={(v) => setCtpat.mutate(v as CtpatStatus)}
                  disabled={!canEdit || setCtpat.isPending}
                  aria-label="CTPAT status"
                  className="mt-1 gap-0 divide-y divide-border/60"
                >
                  {CTPAT_CHOICES.map((c) => (
                    <label key={c.value} className={cn('flex items-start gap-3 py-2.5', canEdit && 'cursor-pointer')}>
                      <RadioGroupItem value={c.value} id={`ctpat-${c.value}`} className="mt-0.5" />
                      <Label htmlFor={`ctpat-${c.value}`} className={cn('text-[13px]', canEdit && 'cursor-pointer')}>{c.label}</Label>
                    </label>
                  ))}
                </RadioGroup>
              </div>
            </>
          )}
        </div>
      </section>
      {cbp?.statements && <StatementPayerCard statements={cbp.statements} canEdit={canEdit} />}
    </div>
  );
}
