/** On the page of a filing: what waits for approval, who approved it, and what an approver can do. */
import { useId, useState } from 'react';
import { Loader2 } from '@/components/icons';
import { BAND, type Tone } from '@/components/dashboard/tones';
import { stamp } from '@/components/shipment-detail/summary';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { lastWords, useApprovalHistory, useApprovalTeam, useDecide } from '@/hooks/useApprovals';
import { useAuthStore } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import type { ApprovalAction, ApprovalPast } from '@/types/approval';
import { Proposed } from './Proposed';
import { askedFor } from './words';

const by = (r: ApprovalPast) => `${r.decidedByName ?? 'An approver'}${r.decidedAt ? `, ${stamp(r.decidedAt)}` : ''}`;

/** One line for each, in the list of what was. */
function past(r: ApprovalPast): string {
  const never = r.outcome === 'FAILED' ? ' The message never left.' : '';
  const asked = `Asked for by ${r.requestedByName}, ${stamp(r.requestedAt)}`;
  if (r.kind === 'EMERGENCY') return `Sent without approval by ${r.requestedByName}, ${stamp(r.requestedAt)}: ${r.note}${never}${r.reviewedByName ? ` Reviewed by ${r.reviewedByName}.` : ''}`;
  if (r.kind === 'OWN_SEND') return `Approved and sent by ${by(r)}.${never}`;
  switch (r.status) {
    case 'USED': return `Approved by ${by(r)}, and sent.${never} ${asked}.`;
    case 'RETURNED': return `Sent back by ${by(r)}: ${r.note} ${asked}.`;
    case 'CANCELLED': return `${asked}.${r.endedWhy ? ` ${r.endedWhy}` : ''}`;
    case 'APPROVED': return `Approved by ${by(r)}. ${asked}.`;
    default: return `${asked}.`;
  }
}

export function ApprovalPanel({ recordId, version, onSend, canSend }: {
  recordId: string;
  /** Of the record as the page shows it: only that is approved. */
  version?: number;
  /** Opens the page's own question before a send. `entityId` is the event's for an in-bond event. */
  onSend: (action: ApprovalAction, emergency: boolean, entityId: string) => void;
  canSend: (action: ApprovalAction, entityId: string) => boolean;
}) {
  const { data: rows } = useApprovalHistory(recordId);
  const { data: team } = useApprovalTeam();
  if (!rows?.length || !team) return null;
  const last = lastWords(rows);
  const open = last.filter((r) => ['REQUESTED', 'APPROVED', 'RETURNED'].includes(r.status) && team.scope !== 'OFF');
  // Each of them, also one that was followed by another send.
  const unreviewed = rows.filter((r) => r.kind === 'EMERGENCY' && !r.reviewedAt);
  const shown = [...unreviewed, ...open];
  const rest = rows.filter((r) => !shown.includes(r));
  return (
    <section aria-labelledby="approval-title" className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-card">
      <h2 id="approval-title" className="border-b border-border/70 px-5 py-3.5 text-[15px] font-semibold">Approval</h2>
      {shown.map((r) => <Current key={r.id} row={r} version={version} mayApprove={team.me.mayApprove} emergencySend={team.emergencySend} onSend={onSend} canSend={canSend(r.action, r.entityId)} />)}
      {rest.length > 0 && (
        <details className="group border-t border-border/70 px-5 py-3 first-of-type:border-t-0" open={shown.length === 0 && rest.length === 1}>
          <summary className="cursor-pointer text-[13px] font-medium">{shown.length > 0 ? 'Earlier' : 'History'} ({rest.length})</summary>
          <ul className="mt-2 space-y-1.5 text-[13px]">
            {rest.map((r) => <li key={r.id} className="break-words"><span className="font-medium">{askedFor(r).name}.</span> {past(r)}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}

function Current({ row: r, version, mayApprove, emergencySend, onSend, canSend }: {
  row: ApprovalPast; version?: number; mayApprove: boolean; emergencySend: boolean; onSend: (action: ApprovalAction, emergency: boolean, entityId: string) => void; canSend: boolean;
}) {
  const id = useId();
  const me = useAuthStore((s) => s.user?.id);
  const decide = useDecide();
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState('');
  const mine = r.requestedById === me;
  const emergency = r.kind === 'EMERGENCY';
  const waiting = r.status === 'REQUESTED' && !r.problem;
  const tone: Tone = emergency ? 'urgent' : r.status === 'APPROVED' && !r.problem ? 'done' : 'soon';
  const busy = decide.isPending;
  const act = (what: 'approve' | 'withdraw' | 'review') => decide.mutate({ id: r.id, what, version });

  const title = emergency ? 'Sent without approval'
    : r.problem === 'CHANGED' ? 'Changed since, so it needs approval again'
    : r.problem === 'APPROVER_GONE' ? 'The approval no longer counts'
    : { REQUESTED: 'Waiting for approval', APPROVED: 'Approved', RETURNED: 'Sent back' }[r.status as string];
  const text = emergency
    ? `${r.requestedByName} sent it ${stamp(r.requestedAt)}: ${r.note}${r.outcome === 'FAILED' ? ' The message never left.' : ''}`
    : r.problem === 'APPROVER_GONE' ? `${r.decidedByName} approved it, but their right to approve ended or changed since, or their two-step sign-in is off. Ask for approval again.`
    : r.status === 'APPROVED' ? `By ${by(r)}.${r.problem ? '' : r.entityType === 'document' ? ' Send it from the documents of this entry.' : ' It can go to CBP as long as nothing in it changes.'}`
    : r.status === 'RETURNED' ? `By ${by(r)}: ${r.note}`
    : `${r.requestedByName} asked for approval ${askedFor(r).to}, ${stamp(r.requestedAt)}.`;

  return (
    <div className="border-t border-border/70 first-of-type:border-t-0">
      <div className={cn('px-5 py-4', BAND[tone])}>
        <p className="text-[14px] font-semibold">{title}{askedFor(r).name !== 'Send' && <span className="font-normal"> ({askedFor(r).name.toLowerCase()})</span>}</p>
        <p className="mt-0.5 break-words text-[13px]">{text}</p>
        {r.proposed && <Proposed of={r.proposed} />}
        {r.warnings.length > 0 && !r.problem && r.status !== 'RETURNED' && (
          <div className="mt-2 text-[13px]">
            <p className="font-medium">Warnings on it</p>
            <ul className="list-disc pl-5">{r.warnings.map((w, i) => <li key={i} className="break-words">{w}</li>)}</ul>
          </div>
        )}
        {r.duplicateReason && !r.problem && <p className="mt-2 break-words text-[13px]"><span className="font-medium">Why a second one for this bill:</span> {r.duplicateReason}</p>}
      </div>
      {returning ? (
        <form className="grid gap-1.5 px-5 py-4" onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: r.id, what: 'send-back', note: note.trim() }, { onSuccess: () => { setReturning(false); setNote(''); } }); }}>
          <Label htmlFor={`${id}-note`}>What has to change</Label>
          <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} autoFocus disabled={busy} />
          <div className="mt-1.5 flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || note.trim().length < 5}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Send back</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setReturning(false)} disabled={busy}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2 px-5 py-3 empty:hidden">
          {emergency && mayApprove && !mine && <Button size="sm" disabled={busy} onClick={() => act('review')}>Mark as reviewed</Button>}
          {!emergency && (
            <>
              {waiting && mayApprove && canSend && <Button size="sm" disabled={busy} onClick={() => onSend(r.action, false, r.entityId)}>Approve and send</Button>}
              {waiting && mayApprove && <Button size="sm" variant="outline" disabled={busy} onClick={() => act('approve')}>Approve</Button>}
              {waiting && !mayApprove && emergencySend && canSend && r.action !== 'CANCEL' && <Button size="sm" variant="outline" disabled={busy} onClick={() => onSend(r.action, true, r.entityId)}>Send without approval</Button>}
              {r.status === 'APPROVED' && !r.problem && canSend && <Button size="sm" disabled={busy} onClick={() => onSend(r.action, false, r.entityId)}>{r.action === 'CANCEL' ? 'Delete at CBP' : 'Send to CBP'}</Button>}
              {(r.status === 'REQUESTED' || r.status === 'APPROVED') && mayApprove && <Button size="sm" variant="outline" disabled={busy} onClick={() => setReturning(true)}>Send back</Button>}
              {(mine || mayApprove) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => act('withdraw')}>{r.status === 'RETURNED' ? 'Dismiss' : 'Withdraw'}</Button>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
