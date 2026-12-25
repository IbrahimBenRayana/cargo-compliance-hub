import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { cbpTrafficApi } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

/** Our staff settle a CBP message that matches no filing. */
export function ReviewMessageForm({ messageId }: { messageId: string }) {
  const [reason, setReason] = useState('');
  const queryClient = useQueryClient();
  const review = useMutation<unknown, Error & { body?: { error?: string } }>({
    mutationFn: () => cbpTrafficApi.review(messageId, reason),
    onSuccess: () => {
      toast.success('Marked as reviewed.');
      return queryClient.invalidateQueries({ queryKey: ['cbp'] });
    },
  });
  const ready = reason.trim().length >= 10 && !review.isPending;

  return (
    <form
      className="space-y-3 rounded-md border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) review.mutate();
      }}
    >
      <div>
        <h3 className="font-medium">This message matches no filing</h3>
        <p id="review-effect" className="mt-1 text-sm text-muted-foreground">
          Read it below and do what it needs. Then mark it as reviewed: it leaves the Unmatched list, and a filing without an answer no longer waits for it.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="review-reason">What is it about, and what did you do?</Label>
        <Textarea id="review-reason" value={reason} maxLength={1000} rows={3} onChange={(e) => setReason(e.target.value)} />
        <p className="text-xs text-muted-foreground">Kept in the audit log with your name.</p>
      </div>
      {review.error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{review.error.body?.error ?? review.error.message}</p>}
      <Button type="submit" aria-describedby="review-effect" disabled={!ready}>{review.isPending ? 'Saving…' : 'Mark as reviewed'}</Button>
    </form>
  );
}
