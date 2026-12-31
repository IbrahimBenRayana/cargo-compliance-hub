/** One CBP statement as CBP sent it: its totals, its entries or, for a monthly one, its periodic daily statements. */
import { Link } from 'react-router-dom';
import { AlertTriangle } from '@/components/icons';
import { cn } from '@/lib/utils';
import type { StatementEntryLine, StatementRead } from '@/types/statement';
import { StatusTag } from './StatusTag';
import { KIND, day, usd } from './words';

const PANEL = 'rounded-xl border border-border/70 bg-card shadow-card';
const TH = 'px-4 py-2 text-left text-[12px] font-medium text-muted-foreground';
const TD = 'block align-top text-[13px] lg:table-cell lg:px-4 lg:py-2.5';
const FACT = 'mr-4 inline-block align-top text-[13px] lg:mr-0 lg:table-cell lg:px-4 lg:py-2.5';
const NUM = 'whitespace-nowrap tabular-nums lg:text-right';
const Lead = ({ children }: { children: string }) => <span className="text-muted-foreground lg:hidden">{children} </span>;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-[14px] font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** MPF, HMF: the short name where the label has one. */
const shortName = (label: string) => label.replace(/^.*\((\w+)\)$/, '$1');

function EntryRows({ entries, linked }: { entries: StatementEntryLine[]; linked: boolean }) {
  return (
    // Columns sized to what is in them: an importer number never breaks, in a narrow panel too.
    <table className="block w-full lg:table">
      <thead className="hidden lg:table-header-group">
        <tr><th scope="col" className={TH}>Entry</th><th scope="col" className={TH}>Importer</th><th scope="col" className={cn(TH, 'text-right')}>Duty</th><th scope="col" className={cn(TH, 'text-right')}>Tax</th><th scope="col" className={cn(TH, 'text-right')}>Fees</th><th scope="col" className={cn(TH, 'text-right')}>Entry total</th></tr>
      </thead>
      <tbody className="block lg:table-row-group">
        {entries.map((e) => (
          <tr key={e.id} className={cn('block space-y-1 border-t border-border/60 px-4 py-3 lg:table-row lg:space-y-0', e.deleted && 'text-muted-foreground')}>
            <td className={cn(TD, 'font-medium')}>
              {linked && e.abiDocumentId ? <Link to={`/abi-documents/${e.abiDocumentId}`} className="whitespace-nowrap font-mono underline-offset-2 hover:underline">{e.entryNumber}</Link> : <span className="whitespace-nowrap font-mono">{e.entryNumber}</span>}
              {e.deleted && <p className="text-[12.5px] font-normal">Taken off this statement by CBP</p>}
              {e.orgName !== undefined && <p className="text-[12.5px] font-normal text-muted-foreground">{e.orgName ?? 'No filing here'}</p>}
            </td>
            <td className={cn(TD, 'lg:w-full')}><Lead>Importer:</Lead><span className="whitespace-nowrap">{e.importerNumber ?? '—'}</span>{e.brokerReference && <span className="text-muted-foreground"> · {e.brokerReference}</span>}</td>
            <td className={cn(FACT, NUM)}><Lead>Duty:</Lead>{usd(e.dutyCents)}</td>
            <td className={cn(FACT, NUM)}><Lead>Tax:</Lead>{usd(e.taxCents)}{e.deferredTax && <span className="block text-[12px] text-muted-foreground">deferred</span>}</td>
            <td className={cn(FACT, NUM)}><Lead>Fees:</Lead>{usd(e.fees.reduce((s, f) => s + f.cents, 0))}{e.fees.filter((f) => f.cents !== 0).map((f) => <span key={f.classCode} className="block whitespace-nowrap text-[12px] text-muted-foreground">{shortName(f.label)} {usd(f.cents)}</span>)}</td>
            <td className={cn(FACT, NUM, 'font-medium', e.deleted && 'line-through')}><Lead>Total:</Lead>{usd(e.lineCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PeriodicDailyRows({ rows, linked }: { rows: StatementRead['periodicDaily']; linked: boolean }) {
  return (
    <table className="block w-full lg:table lg:table-fixed">
      <colgroup><col /><col className="w-[160px]" /><col className="w-[160px]" /></colgroup>
      <thead className="hidden lg:table-header-group">
        <tr><th scope="col" className={TH}>Periodic daily statement</th><th scope="col" className={TH}>Presented</th><th scope="col" className={cn(TH, 'text-right')}>Amount</th></tr>
      </thead>
      <tbody className="block lg:table-row-group">
        {rows.map((r) => (
          <tr key={r.statementNumber} className="block space-y-1 border-t border-border/60 px-4 py-3 lg:table-row lg:space-y-0">
            <td className={cn(TD, 'font-medium')}>{linked && r.statementId ? <Link to={`/statements/${r.statementId}`} className="font-mono underline-offset-2 hover:underline">{r.statementNumber}</Link> : <span className="font-mono">{r.statementNumber}</span>}</td>
            <td className={cn(FACT, 'tabular-nums')}><Lead>Presented:</Lead>{day(r.presentationDate)}</td>
            <td className={cn(FACT, NUM, 'font-medium')}><Lead>Amount:</Lead>{usd(r.amountCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** `linked`: entry and statement numbers open their pages (the customer's own view). */
export function StatementView({ statement: s, linked = true }: { statement: StatementRead; linked?: boolean }) {
  const monthly = s.kind === 'PERIODIC_MONTHLY';
  const live = s.entries.filter((e) => !e.deleted).length;
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Statement" className={PANEL}>
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
          <div>
            <p className="text-[13px] text-muted-foreground">{KIND[s.kind].name}</p>
            <p className="font-mono text-[18px] font-semibold">{s.statementNumber}</p>
          </div>
          <StatusTag stage={s.stage} status={s.status} changed={s.changed} />
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-4">
          <Fact label="Amount due">{usd(s.amountDueCents)}</Fact>
          {s.amountPaidCents !== null && <Fact label="Amount paid">{usd(s.amountPaidCents)}</Fact>}
          <Fact label="Print date">{day(s.printDate)}</Fact>
          {monthly ? <Fact label="Due date">{day(s.dueDate)}</Fact> : <Fact label="Entries">{live}</Fact>}
          {s.onMonthly && <Fact label="Paid with monthly">{linked ? <Link to={`/statements/${s.onMonthly.id}`} className="font-mono underline-offset-2 hover:underline">{s.onMonthly.statementNumber}</Link> : <span className="font-mono">{s.onMonthly.statementNumber}</span>}<span className="block text-[12px] font-normal text-muted-foreground">due {day(s.onMonthly.dueDate)}</span></Fact>}
          {s.processingPort && <Fact label="Processing port">{s.processingPort}</Fact>}
        </dl>
        {s.entriesAddUp === false && (
          <p className="mx-5 mb-4 flex items-start gap-2 rounded-lg bg-soon-tint px-3 py-2 text-[13px]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-soon" aria-hidden />
            The entry lines add up to {usd(s.entriesCents)}, CBP's amount due is {usd(s.amountDueCents)}. CBP's figure is the one to pay.
          </p>
        )}
      </section>

      <section aria-labelledby="statement-lines" className={cn(PANEL, 'overflow-hidden')}>
        <h2 id="statement-lines" className="px-4 py-3 text-[15px] font-semibold">{monthly ? 'Periodic daily statements on it' : 'Entries on it'}</h2>
        {monthly
          ? (s.periodicDaily.length ? <PeriodicDailyRows rows={s.periodicDaily} linked={linked} /> : <p className="border-t border-border/60 px-4 py-3 text-[13px] text-muted-foreground">CBP listed none.</p>)
          : (s.entries.length ? <EntryRows entries={s.entries} linked={linked} /> : <p className="border-t border-border/60 px-4 py-3 text-[13px] text-muted-foreground">CBP listed none.</p>)}
      </section>
      <p className="text-[12.5px] text-muted-foreground">As CBP sent it. Payment is not authorized from MyCargoLens yet.</p>
    </div>
  );
}
