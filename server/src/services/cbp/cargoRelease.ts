/**
 * Which of CBP's cargo release answers (SX) counts for the entry summary it
 * holds.
 *
 * Always worked out from every stored answer, by when CBP's messages reached
 * us, so the result never depends on the order we handled them in, on a retry,
 * or on what else was being sent.
 *
 * An answer with our tag is about exactly one transmission. One without is
 * matched by entry number, so it can be about anything CBP had by then:
 *  - a change that never left cannot be it;
 *  - while a change is waiting for CBP it may be about that one: it waits;
 *  - after CBP refused a change, an acceptance is about the held summary (CBP
 *    does not release a summary it refused), but a rejection may be about the
 *    refused one, so it never undoes a release CBP accepted.
 */
export interface ReleaseAnswer {
  id: string;
  verdict: string;
  /** The transmission our tag names; null when it came without one. */
  about: string | null;
  receivedAt: Date;
}

export interface EntryTransmission { id: string; status: string; createdAt: Date }

export function releaseForHeld<A extends ReleaseAnswer>(entry: {
  heldId: string;
  /** The change still waiting for CBP, if any. */
  pendingId: string | null;
  /** The release status already on the entry, which may come from an earlier summary. */
  current: string | null;
  transmissions: EntryTransmission[];
  answers: A[];
}): A | null {
  const heldSince = entry.transmissions.find((t) => t.id === entry.heldId)?.createdAt.getTime() ?? 0;
  const laterChanges = entry.transmissions.filter((t) => t.id !== entry.heldId && t.status !== 'FAILED' && t.createdAt.getTime() >= heldSince);

  const certain: A[] = [];
  const doubtful: A[] = [];
  for (const answer of entry.answers) {
    if (answer.verdict !== 'ACCEPTED' && answer.verdict !== 'REJECTED') continue;
    if (answer.about) {
      if (answer.about === entry.heldId) certain.push(answer);
      continue;
    }
    if (answer.receivedAt.getTime() < heldSince) continue;
    const couldBe = laterChanges.filter((t) => t.createdAt <= answer.receivedAt);
    if (couldBe.some((t) => t.id === entry.pendingId)) continue;
    (couldBe.length > 0 && answer.verdict === 'REJECTED' ? doubtful : certain).push(answer);
  }

  const accepted = entry.current === 'ACCEPTED' || certain.some((a) => a.verdict === 'ACCEPTED');
  return newest(accepted ? certain : [...certain, ...doubtful]);
}

const newest = <A extends ReleaseAnswer>(answers: A[]): A | null =>
  answers.reduce<A | null>((best, a) => (best && best.receivedAt >= a.receivedAt ? best : a), null);
