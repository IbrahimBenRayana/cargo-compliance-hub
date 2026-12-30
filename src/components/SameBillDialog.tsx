import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { onSameBillQuestion, type SameBillQuestion } from '@/lib/sameBill';

/** Another ISF or entry for this bill is already with CBP, or this one may be: check, or say why sending is right. */
export function SameBillDialog() {
  const [question, setQuestion] = useState<SameBillQuestion | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => onSameBillQuestion((q) => { setReason(''); setQuestion(q); }), []);
  if (!question) return null;

  const { kind, matches, total, earlier, asking, answer } = question;
  const isf = kind === 'isf';
  const one = Math.max(total, matches.length) === 1;
  const typed = reason.trim();
  const title = one ? `Another ${isf ? 'ISF' : 'entry'} for this bill was already sent` : `${total} other ${isf ? 'ISFs' : 'entries'} for this bill were already sent`;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) answer(null); }}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (typed.length >= 5) answer(typed); }} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{earlier ? `CBP may already have this ${isf ? 'ISF' : 'entry'}` : title}</DialogTitle>
            <DialogDescription>
              {earlier
                ? 'Nothing was sent now. An earlier send got no clear answer. Find out whether it reached CBP first: sending it twice can mean two filings.'
                : `Nothing was sent. Check the ${one ? 'other one' : 'others'} first. If you do need to send this one as well, say why.`}
            </DialogDescription>
          </DialogHeader>
          {earlier && matches.length > 0 && <p className="text-sm">{title}:</p>}
          {matches.length > 0 && <ul className="divide-y rounded-md border text-sm">
            {matches.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{m.entryNumber ? `Entry ${m.entryNumber}` : `Bill ${m.bill}`}</span>
                  <span className="block text-xs text-muted-foreground">{m.entryNumber && `Bill ${m.bill}, `}started {new Date(m.createdAt).toLocaleDateString()}</span>
                </span>
                {/* A new tab: this one still holds what is being sent. */}
                <a href={`${isf ? '/shipments' : '/abi-documents'}/${m.id}`} target="_blank" rel="noreferrer" className="shrink-0 font-medium underline underline-offset-2">Open</a>
              </li>
            ))}
          </ul>}
          <div className="grid gap-1.5">
            <Label htmlFor="same-bill-reason">{earlier ? 'What you found' : 'Why a second one is needed'}</Label>
            <Textarea id="same-bill-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder={earlier ? 'For example: checked in ACE, CBP does not have it' : 'For example: split shipment, this is the second part'} aria-describedby="same-bill-kept" />
            <p id="same-bill-kept" className="text-xs text-muted-foreground">Kept in the history with your name.</p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => answer(null)}>{asking ? 'Go back' : 'Do not send'}</Button>
            <Button type="submit" disabled={typed.length < 5}>{asking ? 'Ask for approval' : 'Send anyway'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
