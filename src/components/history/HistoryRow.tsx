/** One thing somebody did: what, who, when, and what it changed. */
import { Link } from 'react-router-dom';
import { stamp } from '@/components/shipment-detail/summary';
import { aboutWords, factWords, fieldWords, valuesMissing, valueWords, whatWords, whoDid } from '@/lib/historyWords';
import { cn } from '@/lib/utils';
import type { HistoryLine } from '@/types/history';

const NOTE = 'text-[12.5px] text-muted-foreground';
/** More than this many changes in one save open on their own. */
const SHOWN = 5;

function Changes({ line: { changes, more } }: { line: HistoryLine }) {
  if (changes.length === 0) return null;
  const list = (
    <dl className="mt-1.5 space-y-1.5">
      {changes.map((c, i) => (
        <div key={i} className="grid gap-x-4 sm:grid-cols-[200px_minmax(0,1fr)]">
          <dt className="break-words text-muted-foreground">{fieldWords(c.field)}</dt>
          <dd className="min-w-0 break-words">
            {valuesMissing(c) ? 'Changed' : (
              <>
                {c.from !== undefined && <><span className="text-muted-foreground">Was </span>{valueWords(c.from, c.field)}<br /></>}
                <span className="text-muted-foreground">Now </span>{valueWords(c.to, c.field)}
              </>
            )}
          </dd>
        </div>
      ))}
      {more > 0 && <p className={NOTE}>And {more.toLocaleString()} more that are not listed.</p>}
    </dl>
  );
  if (changes.length <= SHOWN) return list;
  return <details><summary className="mt-1 cursor-pointer font-medium">{(changes.length + more).toLocaleString()} changes</summary>{list}</details>;
}

function About({ about }: { about: NonNullable<HistoryLine['about']> }) {
  const { text, to } = aboutWords(about);
  return to ? <Link to={to} className="font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">{text}</Link> : <span className="font-medium">{text}</span>;
}

export function HistoryRow({ line }: { line: HistoryLine }) {
  return (
    <li className="px-5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="font-medium">{whatWords(line)}</p>
        <time dateTime={line.at} className={cn('tabular-nums', NOTE)}>{stamp(line.at)}</time>
      </div>
      <p className={cn('break-words', NOTE)}>{whoDid(line)}{line.about && <>, <About about={line.about} /></>}</p>
      {factWords(line).map((f) => <p key={f} className="mt-0.5 break-words">{f}</p>)}
      <Changes line={line} />
    </li>
  );
}
