import { toast } from 'sonner';

/** What to say once a release has gone: with an unknown outcome, sending again could file it twice. */
export function tellReleaseSent(outcome: string): void {
  if (outcome === 'UNKNOWN') toast.warning('We could not confirm that CBP received the release. Do not send it again. The answer will show here.');
  else toast.success('Release sent to CBP. The summary was not sent.');
}
