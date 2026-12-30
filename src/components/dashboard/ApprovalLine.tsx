/** On the dashboard: what waits for this person in the approvals. Nothing when nothing does. */
import { Link } from 'react-router-dom';
import { UserCheck } from '@/components/icons';
import { useApprovalQueue, useApprovalTeam } from '@/hooks/useApprovals';
import { useAuthStore } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import { TINT } from './tones';

export function ApprovalLine() {
  const { data: queue } = useApprovalQueue();
  const { data: team } = useApprovalTeam();
  const me = useAuthStore((s) => s.user?.id);
  if (!queue || !team) return null;
  const rows = queue.data;
  const mine = rows.filter((r) => r.requestedById === me && r.kind !== 'EMERGENCY');
  const good = (r: (typeof rows)[number]) => !r.problem;
  const count = (of: typeof rows, one: string, more: string) => (of.length === 0 ? [] : [`${of.length}${queue.more ? ' or more' : ''} ${of.length === 1 && !queue.more ? one : more}`]);
  const review = team.me.mayApprove ? rows.filter((r) => r.kind === 'EMERGENCY' && r.requestedById !== me) : [];
  const parts = [
    ...count(review, 'filing sent without approval has to be reviewed', 'filings sent without approval have to be reviewed'),
    ...(team.me.mayApprove ? count(rows.filter((r) => r.status === 'REQUESTED' && good(r)), 'filing waits for approval', 'filings wait for approval') : []),
    ...count(mine.filter((r) => r.status === 'APPROVED' && good(r)), 'of your filings is approved and can be sent', 'of your filings are approved and can be sent'),
    ...count(mine.filter((r) => r.status === 'RETURNED'), 'of your filings was sent back', 'of your filings were sent back'),
    ...count(mine.filter((r) => !good(r)), 'of your filings needs approval again', 'of your filings need approval again'),
  ];
  if (parts.length === 0) return null;
  return (
    <section aria-label="Approvals" className="dash-in flex items-center gap-3 rounded-xl border border-border/70 bg-card px-4 py-2.5 text-[13px] shadow-card">
      <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-lg', TINT[review.length > 0 ? 'urgent' : 'soon'])}><UserCheck className="h-4 w-4" aria-hidden /></span>
      <p className="min-w-0 flex-1">{parts.join('. ')}.</p>
      <Link to="/approvals" className="shrink-0 font-medium text-primary underline-offset-2 hover:underline">Open approvals</Link>
    </section>
  );
}
