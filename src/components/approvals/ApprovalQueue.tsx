/** Every filing that waits for approval, is approved and not sent, was sent back, or went without approval. */
import { Link } from 'react-router-dom';
import { AlertTriangle, UserCheck } from '@/components/icons';
import { TINT, type Tone } from '@/components/dashboard/tones';
import { stamp } from '@/components/shipment-detail/summary';
import { Button } from '@/components/ui/button';
import { useApprovalQueue, useApprovalTeam, useDecide } from '@/hooks/useApprovals';
import { useAuthStore } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import type { QueuedApproval } from '@/types/approval';
import { ACTION } from './words';

const TH = 'px-4 py-2 text-left text-[12px] font-medium text-muted-foreground';
// Below `lg` each filing is a block of its own: a table would squeeze or scroll.
const TD = 'block align-top text-[13px] lg:table-cell lg:px-4 lg:py-3';
const Lead = ({ children }: { children: string }) => <span className="text-muted-foreground lg:hidden">{children} </span>;
const EMERGENCY = 'EMERGENCY';
const AGAIN = 'AGAIN';
const GROUPS: Array<{ key: string; title: string; tone: Tone; person: string }> = [
  { key: EMERGENCY, title: 'Sent without approval, to review', tone: 'urgent', person: 'Sent by' },
  { key: 'REQUESTED', title: 'Waiting for approval', tone: 'soon', person: 'Asked by' },
  { key: AGAIN, title: 'Needs approval again', tone: 'soon', person: 'Asked by' },
  { key: 'RETURNED', title: 'Sent back', tone: 'soon', person: 'Sent back by' },
  { key: 'APPROVED', title: 'Approved, not sent yet', tone: 'done', person: 'Approved by' },
];
const groupOf = (r: QueuedApproval) => (r.kind === EMERGENCY ? EMERGENCY : r.problem ? AGAIN : r.status);

function Notice({ tone, title, children }: { tone: Tone; title: string; children?: React.ReactNode }) {
  const Icon = tone === 'urgent' ? AlertTriangle : UserCheck;
  return (
    <div className="rounded-xl border border-border/70 bg-card px-4 py-14 text-center shadow-card">
      <span className={cn('mx-auto grid h-10 w-10 place-items-center rounded-xl', TINT[tone])}><Icon className="h-5 w-5" aria-hidden /></span>
      <p className="mt-3 text-[13px] font-medium">{title}</p>
      {children}
    </div>
  );
}

export function ApprovalQueue() {
  const queue = useApprovalQueue();
  const { data: team } = useApprovalTeam();
  const me = useAuthStore((s) => s.user?.id);
  const decide = useDecide();
  const rows = queue.data?.data;

  let body: React.ReactNode;
  if (!rows) {
    body = queue.isError
      ? <Notice tone="urgent" title="We could not load the approvals."><Button size="sm" className="mt-4" onClick={() => queue.refetch()}>Try again</Button></Notice>
      : <div role="status" aria-label="Loading approvals" className="rounded-xl border border-border/70 bg-card shadow-card">{Array.from({ length: 5 }, (_, i) => <div key={i} className="border-t border-border/60 px-4 py-3.5 first:border-t-0"><div className="dash-sk h-4 w-56" style={{ '--i': i } as React.CSSProperties} /></div>)}</div>;
  } else if (rows.length === 0) {
    body = team?.scope === 'OFF'
      ? <Notice tone="calm" title="Approvals are off."><p className="mt-1 text-[13px] text-muted-foreground">Filings go to CBP without one.</p>{(team.me.mayTurnOn || team.me.mayChange) && <Button asChild size="sm" className="mt-4"><Link to="/settings?tab=approvals">Turn them on</Link></Button>}</Notice>
      : <Notice tone="done" title="Nothing waits for approval." />;
  } else {
    body = GROUPS.map((g) => {
      const mine = rows.filter((r) => groupOf(r) === g.key);
      if (mine.length === 0) return null;
      return (
        <section key={g.key} aria-labelledby={`queue-${g.key}`} className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
          <h2 id={`queue-${g.key}`} className="flex items-center gap-2 border-b border-border/70 px-4 py-3 text-[15px] font-semibold">
            {g.title}<span className={cn('rounded-md px-1.5 py-px text-[12px] font-medium tabular-nums', TINT[g.tone])}>{mine.length}</span>
          </h2>
          <table className="block w-full lg:table lg:table-fixed">
              <colgroup><col /><col className="w-[110px]" /><col className="w-[140px]" /><col className="w-[160px]" /><col className="w-[160px]" /></colgroup>
              <thead className="hidden lg:table-header-group"><tr><th scope="col" className={TH}>Filing</th><th scope="col" className={TH}>What for</th><th scope="col" className={TH}>{g.person}</th><th scope="col" className={TH}>When</th><th scope="col" className={cn(TH, 'text-right')}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody className="block lg:table-row-group">
                {mine.map((r) => {
                  const decided = g.key === 'RETURNED' || g.key === 'APPROVED';
                  return (
                    <tr key={r.id} className="block space-y-1 border-t border-border/60 px-4 py-3 first:border-t-0 lg:table-row lg:space-y-0 lg:first:border-t">
                      <td className={cn(TD, 'font-medium')}>
                        {r.linkUrl ? <Link to={r.linkUrl} className="underline-offset-2 hover:underline">{r.label}</Link> : r.label}
                        {r.importer && <p className="break-words font-normal">{r.importer}</p>}
                        {(r.note || r.outcome === 'FAILED') && <p className="mt-0.5 max-w-[42ch] break-words font-normal text-muted-foreground">{r.note}{r.outcome === 'FAILED' && ' The message never left.'}</p>}
                      </td>
                      <td className={TD}><Lead>For:</Lead>{ACTION[r.action].name}</td>
                      <td className={TD}><Lead>{g.person}</Lead>{decided ? r.decidedByName : r.requestedByName}</td>
                      <td className={cn(TD, 'whitespace-nowrap tabular-nums')}>{stamp((decided && r.decidedAt) || r.requestedAt)}</td>
                      <td className={cn(TD, 'pt-1.5 lg:text-right')}>
                        <span className="inline-flex flex-wrap gap-2 lg:justify-end">
                          {g.key === EMERGENCY && team?.me.mayApprove && r.requestedById !== me && (
                            <Button size="sm" variant="outline" className="h-7 px-2.5 text-[12px]" aria-label={`Mark ${r.label} as reviewed`} disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, what: 'review' })}>Mark as reviewed</Button>
                          )}
                          {r.linkUrl && <Button asChild size="sm" variant="outline" className="h-7 px-2.5 text-[12px]"><Link to={r.linkUrl} aria-label={`Open ${r.label}`}>Open</Link></Button>}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
        </section>
      );
    });
  }
  return (
    <div className="dash-enter mx-auto flex max-w-[1200px] flex-col gap-5 pb-16">
      <div>
        <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.01em]">Approvals</h1>
        <p className="mt-0.5 text-[13px] text-muted-foreground">Open a filing to read it, then approve it or send it back.</p>
      </div>
      {body}
      {queue.data?.more && <p className="text-[13px] text-muted-foreground">Only the newest are listed. Older ones show as you finish these.</p>}
    </div>
  );
}
