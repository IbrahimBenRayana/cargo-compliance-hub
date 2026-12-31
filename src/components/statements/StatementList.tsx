/** The org's CBP statements: one row each, newest printed first. Read only. */
import { Link } from 'react-router-dom';
import { AlertTriangle, Receipt } from '@/components/icons';
import { TINT, type Tone } from '@/components/dashboard/tones';
import { Button } from '@/components/ui/button';
import { useStatements } from '@/hooks/useStatements';
import { cn } from '@/lib/utils';
import { StatusTag } from './StatusTag';
import { KIND, day, usd } from './words';

const TH = 'px-4 py-2 text-left text-[12px] font-medium text-muted-foreground';
// Below `lg` each statement is a block of its own: a table would squeeze or scroll.
// Its small facts sit on one line there.
const TD = 'block align-top text-[13px] lg:table-cell lg:px-4 lg:py-3';
const FACT = 'mr-4 inline-block align-top text-[13px] lg:mr-0 lg:table-cell lg:px-4 lg:py-3';
const Lead = ({ children }: { children: string }) => <span className="text-muted-foreground lg:hidden">{children} </span>;

function Notice({ tone, title, children }: { tone: Tone; title: string; children?: React.ReactNode }) {
  const Icon = tone === 'urgent' ? AlertTriangle : Receipt;
  return (
    <div className="rounded-xl border border-border/70 bg-card px-4 py-14 text-center shadow-card">
      <span className={cn('mx-auto grid h-10 w-10 place-items-center rounded-xl', TINT[tone])}><Icon className="h-5 w-5" aria-hidden /></span>
      <p className="mt-3 text-[13px] font-medium">{title}</p>
      {children}
    </div>
  );
}

export function StatementList() {
  const { data: rows, isError, refetch } = useStatements();

  let body: React.ReactNode;
  if (!rows) {
    body = isError
      ? <Notice tone="urgent" title="We could not load the statements."><Button size="sm" className="mt-4" onClick={() => refetch()}>Try again</Button></Notice>
      : <div role="status" aria-label="Loading statements" className="rounded-xl border border-border/70 bg-card shadow-card">{Array.from({ length: 5 }, (_, i) => <div key={i} className="border-t border-border/60 px-4 py-3.5 first:border-t-0"><div className="dash-sk h-4 w-56" style={{ '--i': i } as React.CSSProperties} /></div>)}</div>;
  } else if (rows.length === 0) {
    body = (
      <Notice tone="calm" title="No statements yet.">
        <p className="mx-auto mt-1 max-w-[46ch] text-[13px] text-muted-foreground">When CBP puts your entries on a daily or periodic statement, it shows here on its print date.</p>
      </Notice>
    );
  } else {
    body = (
      <section aria-label="Statements" className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
        <table className="block w-full lg:table lg:table-fixed">
          <colgroup><col className="w-[150px]" /><col className="w-[150px]" /><col className="w-[130px]" /><col className="w-[90px]" /><col className="w-[140px]" /><col /></colgroup>
          <thead className="hidden lg:table-header-group">
            <tr><th scope="col" className={TH}>Statement</th><th scope="col" className={TH}>Kind</th><th scope="col" className={TH}>Print date</th><th scope="col" className={cn(TH, 'text-right')}>Entries</th><th scope="col" className={cn(TH, 'text-right')}>Amount due</th><th scope="col" className={TH}>Status</th></tr>
          </thead>
          <tbody className="block lg:table-row-group">
            {rows.map((s) => (
              <tr key={s.id} className="block space-y-0.5 border-t border-border/60 px-4 py-3 first:border-t-0 hover:bg-muted/40 lg:table-row lg:space-y-0 lg:first:border-t">
                <td className={cn(TD, 'font-medium')}>
                  <Link to={`/statements/${s.id}`} className="font-mono underline-offset-2 hover:underline">{s.statementNumber}</Link>
                </td>
                <td className={FACT}>{KIND[s.kind].short}</td>
                <td className={cn(FACT, 'whitespace-nowrap tabular-nums')}><Lead>Printed:</Lead>{day(s.printDate)}</td>
                <td className={cn(FACT, 'tabular-nums lg:text-right')}><Lead>Entries:</Lead>{s.kind === 'PERIODIC_MONTHLY' ? '—' : s.entries}</td>
                <td className={cn(FACT, 'font-medium tabular-nums lg:text-right')}><Lead>Due:</Lead>{usd(s.amountDueCents)}</td>
                <td className={TD}>
                  <StatusTag stage={s.stage} status={s.status} changed={s.changed} />
                  {s.onMonthly && <p className="mt-0.5 text-[12.5px] text-muted-foreground">On monthly <Link to={`/statements/${s.onMonthly.id}`} className="font-mono underline-offset-2 hover:underline">{s.onMonthly.statementNumber}</Link>, due {day(s.onMonthly.dueDate)}</p>}
                  {s.kind === 'PERIODIC_MONTHLY' && s.dueDate && <p className="mt-0.5 text-[12.5px] text-muted-foreground">Due {day(s.dueDate)}</p>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  return (
    <div className="dash-enter mx-auto flex max-w-[1200px] flex-col gap-5 pb-16">
      <header>
        <h1 className="text-[24px] font-semibold">Statements</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-muted-foreground">The duty statements CBP sends for your entries. Paying them is not here yet: authorize payment in ACE or as you do today.</p>
      </header>
      {body}
    </div>
  );
}
