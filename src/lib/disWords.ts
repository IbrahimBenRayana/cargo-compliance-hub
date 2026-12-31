import type { DisCertSent } from '@/api/client';

/** What became of a document sent to CBP, as in docs/specs/dis.md, "In the app". Received is never "accepted". */
export function sentWords({ state, sendStatus, cbpTexts }: Pick<DisCertSent, 'state' | 'sendStatus' | 'cbpTexts'>): string {
  const why = cbpTexts.length > 0 ? `: ${cbpTexts.join('. ')}` : '';
  if (sendStatus === 'FAILED' || sendStatus === 'NOT_RECEIVED') return 'CBP did not get it';
  switch (state) {
    case 'RECEIVED': return 'CBP received it. This is not an approval';
    case 'REFUSED': return `CBP refused it${why}`;
    case 'UNDER_REVIEW': return 'CBP is reviewing it';
    case 'ACCEPTED': return 'CBP accepted it';
    case 'REJECTED': return `CBP rejected it${why}`;
  }
  if (sendStatus === 'UNKNOWN') return 'We are checking whether CBP has it. Do not send it again';
  if (sendStatus === 'CONDITIONAL') return 'CBP answered with neither yes nor no. Read its message';
  return 'Sent, waiting for CBP';
}
