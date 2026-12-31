/** Review: how far the FDA data of each line is, and what is left. */
import type { ABIDocumentDraft } from '@/api/client';
import { Card, CardContent } from '@/components/ui/card';
import { formatHtsCode } from '@/lib/htsFormat';
import { FdaChip } from './FdaChip';
import { errorsIn, linesOf, whole } from './lineData';
import { PastRefusalsReview } from './PastRefusals';
import { useFda } from './useFda';

export function FdaReview({ draft }: { draft: ABIDocumentDraft }) {
  const fda = useFda(draft);
  const lines = linesOf(draft).flatMap(({ line, item }) => {
    const mine = (item.pga ?? []).flatMap((d, at) => (d.agency === 'FDA' ? [{ d, at }] : []));
    return mine.length > 0 ? [{ line, item, declarations: mine.map((m) => m.d), issues: fda.issues.filter((i) => i.line === line && mine.some((m) => m.at === i.declaration)) }] : [];
  });
  if (!fda.on || lines.length === 0) return null;
  const onEntry = errorsIn(fda.issues.filter((i) => i.line === null));
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <h4 className="text-sm font-semibold">FDA</h4>
        {fda.state === 'failed' && <p role="alert" className="text-[13px] text-soon">We could not check the FDA data. <button type="button" className="font-medium underline underline-offset-2" onClick={fda.retry}>Try again</button></p>}
        {onEntry.length > 0 && <ul className="space-y-0.5 text-[13px]">{onEntry.map((i) => <li key={i.code}>{i.message}</li>)}</ul>}
        <ul className="divide-y divide-border/70 border-t border-border/70">
          {lines.map(({ line, item, declarations, issues }) => {
            const left = [...new Set(errorsIn(issues).map((i) => i.message))];
            const warnings = [...new Set(issues.filter((i) => i.severity === 'warning').map((i) => i.message))];
            const notices = [...new Set(declarations.flatMap((d) => { const n = d.data?.priorNotice; return !n ? [] : [n.kind === 'inEntry' ? 'Prior Notice goes with this entry.' : `Prior Notice already filed: ${n.confirmationNumber || 'no number yet'}.`]; }))];
            return (
              <li key={line} className="py-2.5 last:pb-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                  <span className="text-muted-foreground">Line {line + 1}</span>
                  <span className="font-mono font-medium">{formatHtsCode(item.htsNumber ?? '')}</span>
                  <span className="min-w-0 break-words">{item.description}</span>
                  <FdaChip declarations={declarations} issues={issues} state={fda.state} held={onEntry.length > 0} />
                </div>
                {notices.map((n) => <p key={n} className="mt-1 text-xs text-muted-foreground">{n}</p>)}
                {left.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">{left.map((m) => <li key={m}>{m}</li>)}</ul>}
                {warnings.map((m) => <p key={m} className="mt-1 text-xs text-soon">{m}</p>)}
              </li>
            );
          })}
        </ul>
        <PastRefusalsReview firms={lines.flatMap((l) => l.declarations.flatMap((d) => whole(d).data?.parties ?? []))} />
        <p className="text-xs text-muted-foreground">Ready means our checks found nothing missing. FDA decides after CBP passes the entry on.</p>
      </CardContent>
    </Card>
  );
}
