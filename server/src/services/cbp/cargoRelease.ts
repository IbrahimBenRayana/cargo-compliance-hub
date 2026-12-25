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
 *
 * A replacement keeps a release CBP accepted for the version before it. It
 * does not keep a rejection: that was about data CBP has replaced since, so
 * the entry waits for the answer to its own.
 */
export interface ReleaseAnswer {
  id: string;
  verdict: string;
  /** The transmission our tag names; null when it came without one. */
  about: string | null;
  receivedAt: Date;
  /** Its place among the answers of one message. */
  part?: number;
}

export interface EntryTransmission { id: string; status: string; createdAt: Date }

export interface ReleaseOnFile<A> {
  /** The answer that counts, and the version it is about. */
  answer: A | null;
  version: string | null;
  /** The newest version CBP ever released, even if it rejected one since. */
  released: string | null;
}

export function releaseOnFile<A extends ReleaseAnswer>(entry: {
  /** The summary CBP holds, then the ones it replaced, newest first. */
  versions: string[];
  /** The change still waiting for CBP, if any. */
  pendingId: string | null;
  /** The release status already on the entry; counts when no stored answer explains it. */
  current: string | null;
  transmissions: EntryTransmission[];
  answers: A[];
}): ReleaseOnFile<A> {
  const found = entry.versions.map((id) => ({ id, ...answersAbout(id, entry) }));
  const released = found.find((v) => v.certain.some((a) => a.verdict === 'ACCEPTED'))?.id ?? null;
  const unexplained = entry.current === 'ACCEPTED' && found.every((v) => v.certain.length === 0);

  for (const v of found) {
    const answer = newest(released || unexplained ? v.certain : [...v.certain, ...v.doubtful]);
    if (!answer) continue;
    if (v.id !== entry.versions[0] && answer.verdict === 'REJECTED') break;
    return { answer, version: v.id, released };
  }
  return { answer: null, version: null, released };
}

function answersAbout<A extends ReleaseAnswer>(
  versionId: string,
  entry: { pendingId: string | null; transmissions: EntryTransmission[]; answers: A[] },
): { certain: A[]; doubtful: A[] } {
  const since = entry.transmissions.find((t) => t.id === versionId)?.createdAt.getTime() ?? 0;
  const laterChanges = entry.transmissions.filter((t) => t.id !== versionId && !['FAILED', 'NOT_RECEIVED'].includes(t.status) && t.createdAt.getTime() >= since);

  const certain: A[] = [];
  const doubtful: A[] = [];
  for (const answer of entry.answers) {
    if (answer.verdict !== 'ACCEPTED' && answer.verdict !== 'REJECTED') continue;
    if (answer.about) {
      if (answer.about === versionId) certain.push(answer);
      continue;
    }
    if (answer.receivedAt.getTime() < since) continue;
    const couldBe = laterChanges.filter((t) => t.createdAt <= answer.receivedAt);
    if (couldBe.some((t) => t.id === entry.pendingId)) continue;
    (couldBe.length > 0 && answer.verdict === 'REJECTED' ? doubtful : certain).push(answer);
  }
  return { certain, doubtful };
}

const compare = (a: ReleaseAnswer, b: ReleaseAnswer) =>
  a.receivedAt.getTime() - b.receivedAt.getTime() || (a.part ?? 0) - (b.part ?? 0) || (a.id > b.id ? 1 : -1);

const newest = <A extends ReleaseAnswer>(answers: A[]): A | null =>
  answers.reduce<A | null>((best, a) => (best && compare(best, a) > 0 ? best : a), null);
