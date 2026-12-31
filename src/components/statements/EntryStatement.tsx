/** On an entry: the CBP statements it is on, with this entry's own amount only. Nothing while there are none. */
import { Link } from 'react-router-dom';
import { useEntryStatements } from '@/hooks/useStatements';
import { StatusTag } from './StatusTag';
import { KIND, day, usd } from './words';

export function EntryStatement({ entryId }: { entryId: string }) {
  const { data: lines } = useEntryStatements(entryId);
  if (!lines?.length) return null;
  return (
    <section aria-labelledby="statement-title" className="rounded-xl border border-border/70 bg-card p-5 shadow-card">
      <h2 id="statement-title" className="text-[15px] font-semibold">CBP statement</h2>
      <ul className="mt-2 divide-y divide-border/60">
        {lines.map((l) => (
          <li key={l.statementId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-[13px]">
            <p className={l.deleted ? 'text-muted-foreground' : undefined}>
              {l.deleted ? 'Taken off ' : 'On '}{KIND[l.kind].name.toLowerCase()}{' '}
              <Link to={`/statements/${l.statementId}`} className="font-mono font-medium underline-offset-2 hover:underline">{l.statementNumber}</Link>
              {l.deleted ? ' by CBP.' : <>, <span className="font-medium tabular-nums">{usd(l.lineCents)}</span> for this entry. Print date {day(l.printDate)}.</>}
            </p>
            <StatusTag stage={l.stage} status={l.status} changed={l.changed} />
          </li>
        ))}
      </ul>
    </section>
  );
}
