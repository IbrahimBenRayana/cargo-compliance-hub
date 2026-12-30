import { useState } from 'react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { cbpTrafficApi, type ResolveOutcome, type ResolveRefusal } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';

const CHOICES: { value: ResolveOutcome; label: string; effect: string }[] = [
  { value: 'RECEIVED', label: 'CBP has it', effect: 'We go back to waiting for its answer.' },
  { value: 'NOT_RECEIVED', label: 'CBP does not have it', effect: 'The filing goes back to what it was, and the customer is told to send it again. If CBP has it after all, that is a double filing.' },
];

/** Our staff settle a send nobody knows whether CBP received. The server refuses while anything says CBP answered. */
export function ResolveSendForm({ transmissionId, mayBeRejected = false }: { transmissionId: string; /** A release still waiting, while CBP repeated an earlier rejection without our tag. */ mayBeRejected?: boolean }) {
  const [outcome, setOutcome] = useState<ResolveOutcome | null>(mayBeRejected ? 'NOT_RECEIVED' : null);
  const [reason, setReason] = useState('');
  const [checkedWhere, setCheckedWhere] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const queryClient = useQueryClient();

  const resolve = useMutation<{ status: string }, Error & { body?: ResolveRefusal }, string[]>({
    mutationFn: (read) => cbpTrafficApi.resolve(transmissionId, { outcome: outcome!, reason, checkedWhere, reviewed: read }),
    onSuccess: ({ status }) => {
      toast.success(status === 'NOT_RECEIVED' ? 'Settled. The filing can be sent again.' : 'Settled. Waiting for the answer from CBP.');
      return queryClient.invalidateQueries({ queryKey: ['cbp'] });
    },
    // New messages may have come in since the last try: they have to be read too.
    onError: () => setReviewed(false),
  });
  const refusal = resolve.error?.body;
  const messages = refusal?.messages ?? [];
  const texts = useQueries({ queries: messages.map(({ id, text }) => ({ queryKey: ['cbp', 'inbound', id], queryFn: () => cbpTrafficApi.inboundMessage(id), enabled: text === undefined })) });
  const toReview = outcome === 'NOT_RECEIVED' && refusal?.code === 'REVIEW_MESSAGES';
  const ready = !!outcome && reason.trim().length >= 10 && checkedWhere.trim().length >= 3 && (!toReview || reviewed);

  return (
    <form
      className="space-y-4 rounded-md border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !resolve.isPending) resolve.mutate(toReview ? messages.map((m) => m.id) : []);
      }}
    >
      <div>
        <h3 className="font-medium">{mayBeRejected ? 'Did CBP reject this release?' : 'Does CBP have this send?'}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{mayBeRejected
          ? 'CBP repeated an earlier rejection without our tag, so it may be the answer to this release. Check with CBP. If CBP does not have the release, settle it here and the customer can send it again. If CBP has it, leave this open.'
          : 'The connection failed while it was being sent. Check with CBP, then settle it here.'}</p>
      </div>

      {!mayBeRejected && <RadioGroup value={outcome ?? ''} onValueChange={(v) => setOutcome(v as ResolveOutcome)} aria-label="Does CBP have this send?">
        {CHOICES.map((c) => (
          <div key={c.value} className="flex items-start gap-2">
            <RadioGroupItem value={c.value} id={`resolve-${c.value}`} className="mt-0.5" aria-describedby={`resolve-${c.value}-effect`} />
            <div>
              <Label htmlFor={`resolve-${c.value}`}>{c.label}</Label>
              <p id={`resolve-${c.value}-effect`} className="text-sm text-muted-foreground">{c.effect}</p>
            </div>
          </div>
        ))}
      </RadioGroup>}

      <div className="space-y-1.5">
        <Label htmlFor="resolve-where">Where did you check?</Label>
        <Input id="resolve-where" value={checkedWhere} maxLength={200} placeholder="ACE Portal, CBP client representative" onChange={(e) => setCheckedWhere(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="resolve-reason">What did you find?</Label>
        <Textarea id="resolve-reason" value={reason} maxLength={1000} rows={3} onChange={(e) => setReason(e.target.value)} />
        <p className="text-xs text-muted-foreground">Kept in the audit log with your name.</p>
      </div>

      {resolve.error && (
        <div role="alert" className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <p>{refusal?.error ?? resolve.error.message}</p>
          {messages.map((m, i) => (
            <div key={m.id}>
              <p className="text-xs font-medium">{m.application ?? 'Unknown type'}, received {new Date(m.receivedAt).toLocaleString()}</p>
              <pre className="mt-1 max-h-48 overflow-auto rounded border bg-background p-2 font-mono text-[11px] text-foreground">
                {m.text ?? texts[i]?.data?.message.rawText ?? (texts[i]?.isError ? 'Could not load this message.' : 'Loading…')}
              </pre>
              {texts[i]?.isError && <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => texts[i].refetch()}>Try again</Button>}
            </div>
          ))}
        </div>
      )}
      {toReview && (
        <div className="flex items-start gap-2">
          <Checkbox id="resolve-reviewed" className="mt-0.5" checked={reviewed} disabled={!texts.every((q, i) => q.data || messages[i].text !== undefined)} onCheckedChange={(v) => setReviewed(v === true)} />
          <Label htmlFor="resolve-reviewed" className="leading-snug">{mayBeRejected ? 'I read these messages, and none of them shows that CBP has this release' : 'I read these messages, and none of them is about this send'}</Label>
        </div>
      )}

      <Button type="submit" disabled={!ready || resolve.isPending}>{resolve.isPending ? 'Checking the CBP queue…' : 'Settle this send'}</Button>
    </form>
  );
}
