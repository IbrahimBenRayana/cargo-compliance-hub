/** The money on an entry: value, duty by kind, fees and total, as our own estimate. */
import { Button } from '@/components/ui/button';
import { useDutyEstimate } from '@/hooks/useAbiDocument';
import { cn } from '@/lib/utils';
import { dutyByKind, type PricedEntry } from './money';

const usd = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function rateDate(raw: string): string {
  const d = new Date(`${raw.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3').slice(0, 10)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function Row({ label, cents, strong }: { label: string; cents: number; strong?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-4 py-1.5', strong && 'mt-1.5 border-t border-border/70 pt-3 text-[15px] font-semibold')}>
      <dt className={strong ? undefined : 'text-muted-foreground'}>{label}</dt>
      <dd className="shrink-0 tabular-nums">{usd(cents)}</dd>
    </div>
  );
}

function Priced({ estimate }: { estimate: PricedEntry }) {
  const { totals, lines } = estimate;
  const otherFees = totals.fees.filter((f) => f.classCode !== '499' && f.classCode !== '501');
  const rest = totals.totalCents - totals.dutyCents - totals.adCvdCents - totals.fees.reduce((sum, f) => sum + f.amountCents, 0);
  return (
    <>
      <dl className="mt-3 text-[13px]">
        <Row label="Total entered value" cents={lines.reduce((sum, l) => sum + l.valueDollars, 0) * 100} />
        {dutyByKind(estimate).map((k) => <Row key={k.label} {...k} />)}
        {totals.adCvdCents > 0 && <Row label="Antidumping and countervailing duty" cents={totals.adCvdCents} />}
        <Row label="Merchandise processing fee (MPF)" cents={totals.mpfCents} />
        <Row label="Harbor maintenance fee (HMF)" cents={totals.hmfCents} />
        {otherFees.map((f) => <Row key={f.classCode} label={f.label} cents={f.amountCents} />)}
        {rest > 0 && <Row label="Other taxes" cents={rest} />}
        <Row label="Estimated total" cents={totals.totalCents} strong />
      </dl>
      <p className="mt-2 text-[12.5px] text-muted-foreground">
        Our estimate, not a CBP figure. It uses the tariff numbers on this entry and the rates for {rateDate(estimate.applicabilityDate)}. CBP decides the final amounts.
      </p>
    </>
  );
}

export function EntryMoney({ entryId }: { entryId: string }) {
  const { data, isLoading, isError, refetch } = useDutyEstimate(entryId);
  return (
    <section aria-labelledby="money-title" className="rounded-xl border border-border/70 bg-card p-5 shadow-card">
      <h2 id="money-title" className="text-[15px] font-semibold">Estimated duty and fees</h2>
      {isLoading ? (
        <div role="status" aria-label="Loading the estimate" className="dash-sk mt-3 h-24 w-full" />
      ) : isError || !data ? (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px]">
          <p>We could not load the estimate.</p>
          <Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button>
        </div>
      ) : data.estimable === true ? (
        <Priced estimate={data} />
      ) : (
        <div className="mt-2 text-[13px]">
          <p>We cannot estimate this entry yet.</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-muted-foreground">
            {(data as { issues: { message: string }[] }).issues.slice(0, 5).map((issue, i) => <li key={i} className="break-words">{issue.message}</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}
