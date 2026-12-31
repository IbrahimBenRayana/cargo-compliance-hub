/** In the question before a send: that it needs approval first, or that it goes without one and why. */
import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { SendApproval } from '@/hooks/useApprovals';
import { named } from './words';

export function BeforeSend({ approval, disabled }: { approval: SendApproval; disabled?: boolean }) {
  const id = useId();
  const { state, team, live, why, mayEmergency, asEmergency, reason, setReason, setEmergency } = approval;
  if (!approval.needed) return null;
  if (state === 'approve' || (state === 'send' && team?.me.mayApprove && live?.status !== 'APPROVED')) {
    return <p className="text-left text-[13px] text-muted-foreground">Sending it counts as your approval, and is recorded with your name.</p>;
  }
  if (state === 'send') return null;
  if (state === 'waiting' && !mayEmergency) return <p className="text-left text-[13px]">Approval was asked for already.</p>;

  const who = named((team?.approvers ?? []).map((a) => a.name));
  const asks = `${who || 'An approver'} can approve it. Nothing goes to CBP now.`;
  const options = [
    ...(state === 'ask' ? [{ value: 'ask', label: 'Ask for approval', text: asks }] : []),
    ...(mayEmergency ? [{ value: 'emergency', label: 'Send now without approval', text: 'Only if it cannot wait. Every approver is told at once, and one of them has to review it.' }] : []),
  ];
  return (
    <div className="grid gap-3 text-left">
      {why && <p role="alert" className="rounded-lg bg-soon-tint px-3 py-2 text-[13px]">{why}</p>}
      {options.length === 1 && !asEmergency ? <p className="text-[13px]">{`This needs approval first. ${asks}`}</p> : (
        <fieldset>
          <legend className="text-[13.5px] font-semibold">This needs approval before it goes to CBP</legend>
          <RadioGroup value={asEmergency ? 'emergency' : 'ask'} onValueChange={(v) => setEmergency(v === 'emergency')} disabled={disabled} className="mt-2 gap-0 overflow-hidden rounded-lg border">
            {options.map((o) => (
              <div key={o.value} className={cn('flex items-start gap-3 border-t px-3 py-3 first:border-t-0', (o.value === 'emergency') === asEmergency && 'bg-muted/50')}>
                <RadioGroupItem id={`${id}-${o.value}`} value={o.value} aria-describedby={`${id}-${o.value}-text`} className="mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <Label htmlFor={`${id}-${o.value}`} className="cursor-pointer text-[13.5px] font-medium leading-5">{o.label}</Label>
                  <p id={`${id}-${o.value}-text`} className="mt-0.5 text-[12.5px] text-muted-foreground">{o.text}</p>
                </div>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
      )}
      {asEmergency && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-reason`}>Why it cannot wait</Label>
          <Textarea id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} disabled={disabled} placeholder="For example: the vessel arrives tonight and no approver answers" aria-describedby={`${id}-kept`} />
          <p id={`${id}-kept`} className="text-[12px] text-muted-foreground">Kept in the history with your name.</p>
        </div>
      )}
    </div>
  );
}
