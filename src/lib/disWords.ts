import type { DisCertSent } from '@/api/client';

/** What became of a document sent to CBP, as in docs/specs/dis.md, "In the app". Received is never "accepted". */
export function sentWords({ state, sendStatus, cbpTexts, answered }: Pick<DisCertSent, 'state' | 'sendStatus' | 'cbpTexts'> & { answered: boolean }): string {
  const why = cbpTexts.length > 0 ? `: ${cbpTexts.join('. ')}` : '';
  if (sendStatus === 'NOT_RECEIVED' && answered && state === 'WAITING') return 'CBP answered this after all. Read its message, and do not send it again';
  if (sendStatus === 'CONDITIONAL') return "CBP's answer is unclear, or its answers contradict each other. Read its messages";
  if (sendStatus === 'QUEUED') return 'Being sent';
  if (sendStatus === 'FAILED' || (sendStatus === 'NOT_RECEIVED' && !answered)) return 'CBP did not get it';
  switch (state) {
    case 'RECEIVED': return 'CBP received it. This is not an approval';
    case 'REFUSED': return `CBP refused it${why}`;
    case 'UNDER_REVIEW': return 'CBP is reviewing it';
    case 'ACCEPTED': return 'CBP accepted it';
    case 'REJECTED': return `CBP rejected it${why}`;
  }
  if (sendStatus === 'UNKNOWN') return 'We are checking whether CBP has it. Do not send it again';
  return 'Sent, waiting for CBP';
}
