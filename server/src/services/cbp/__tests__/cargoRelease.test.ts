/** Which stored cargo release answer counts for the summary CBP holds. */
import { describe, it, expect } from 'vitest';
import { releaseOnFile, type ReleaseAnswer } from '../cargoRelease.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
const sent = (id: string, minute: number, status = 'SENT') => ({ id, status, createdAt: at(minute) });
let n = 0;
const sx = (verdict: string, minute: number, about: string | null = null): ReleaseAnswer => ({ id: `m${n++}`, verdict, about, receivedAt: at(minute) });
const HELD = sent('held', 0, 'ACCEPTED');
const of = (over: Partial<Parameters<typeof releaseOnFile>[0]>) =>
  releaseOnFile({ versions: ['held'], pendingId: null, current: null, transmissions: [HELD], answers: [], ...over }).answer?.verdict ?? null;

describe('an answer with our tag', () => {
  it('counts for the held summary only', () => {
    expect(of({ answers: [sx('ACCEPTED', 1, 'held')] })).toBe('ACCEPTED');
    expect(of({ transmissions: [HELD, sent('refused', 1, 'REJECTED')], answers: [sx('ACCEPTED', 2, 'refused')] })).toBeNull();
  });

  it('counts while a change is waiting, and undoes an acceptance when it is newer', () => {
    const transmissions = [HELD, sent('change', 2)];
    expect(of({ transmissions, pendingId: 'change', answers: [sx('ACCEPTED', 3, 'held')] })).toBe('ACCEPTED');
    expect(of({ transmissions, pendingId: 'change', current: 'ACCEPTED', answers: [sx('ACCEPTED', 1, 'held'), sx('REJECTED', 3, 'held')] })).toBe('REJECTED');
  });
});

describe('an answer without our tag', () => {
  it('counts when only the held summary can be meant', () => {
    expect(of({ answers: [sx('REJECTED', 1)] })).toBe('REJECTED');
  });

  it('belongs to an earlier summary when it came before the held one was sent', () => {
    expect(of({ transmissions: [sent('earlier', -5), HELD], answers: [sx('ACCEPTED', -1)] })).toBeNull();
  });

  it('waits while a change sent before it is unanswered', () => {
    const transmissions = [HELD, sent('change', 2)];
    expect(of({ transmissions, pendingId: 'change', answers: [sx('ACCEPTED', 3)] })).toBeNull();
    expect(of({ transmissions, pendingId: 'change', answers: [sx('ACCEPTED', 1)] }), 'came before the change').toBe('ACCEPTED');
  });

  it('a rejection is about the held summary when CBP did not receive the change', () => {
    expect(of({ transmissions: [HELD, sent('change', 2, 'NOT_RECEIVED')], current: 'ACCEPTED', answers: [sx('ACCEPTED', 1), sx('REJECTED', 3)] })).toBe('REJECTED');
  });

  it('is about the held summary when the change never left', () => {
    const transmissions = [HELD, sent('unsent', 2, 'FAILED')];
    expect(of({ transmissions, answers: [sx('REJECTED', 3)] })).toBe('REJECTED');
    expect(of({ transmissions, current: 'ACCEPTED', answers: [sx('ACCEPTED', 1), sx('REJECTED', 3)] })).toBe('REJECTED');
  });

  describe('after CBP refused a change', () => {
    const transmissions = [HELD, sent('refused', 2, 'REJECTED')];

    it('an acceptance is about the held summary', () => {
      expect(of({ transmissions, answers: [sx('ACCEPTED', 3)] })).toBe('ACCEPTED');
    });

    it('a rejection counts only while there is no acceptance, applied or stored', () => {
      expect(of({ transmissions, answers: [sx('REJECTED', 3)] })).toBe('REJECTED');
      expect(of({ transmissions, answers: [sx('ACCEPTED', 1), sx('REJECTED', 3)] })).toBe('ACCEPTED');
      expect(of({ transmissions, answers: [sx('REJECTED', 3), sx('ACCEPTED', 4)] })).toBe('ACCEPTED');
      expect(of({ transmissions, current: 'ACCEPTED', answers: [sx('REJECTED', 3)] })).toBeNull();
    });

    it('a rejection from before that change still counts', () => {
      expect(of({ transmissions, current: 'ACCEPTED', answers: [sx('REJECTED', 1)] })).toBe('REJECTED');
    });
  });
});

it('of two answers in one message the last one counts', () => {
  const answers = [{ ...sx('REJECTED', 5), part: 12 }, { ...sx('ACCEPTED', 5), part: 3 }];
  for (const listed of [answers, [...answers].reverse()]) {
    expect(releaseOnFile({ versions: ['v'], pendingId: null, current: null, transmissions: [{ id: 'v', status: 'ACCEPTED', createdAt: at(0) }], answers: listed }).answer?.verdict).toBe('REJECTED');
  }
});

it('the newest answer counts, whatever order they are listed in', () => {
  const older = sx('REJECTED', 1, 'held');
  const newer = sx('ACCEPTED', 2, 'held');
  expect(of({ answers: [older, newer] })).toBe('ACCEPTED');
  expect(of({ answers: [newer, older] })).toBe('ACCEPTED');
});

it('an informational message is not an answer', () => {
  expect(of({ answers: [sx('INFO', 1, 'held')] })).toBeNull();
});

it('two answers of the same moment always give the same result', () => {
  const [a, b] = [sx('REJECTED', 1, 'held'), sx('ACCEPTED', 1, 'held')];
  expect(of({ answers: [a, b] })).toBe(of({ answers: [b, a] }));
});

describe('a replacement CBP has not answered the release of', () => {
  const versions = ['held', 'before', 'first'];
  const transmissions = [sent('first', -20), sent('before', -10), HELD];

  it('keeps the release of the version before it, not a rejection', () => {
    expect(of({ versions, transmissions, answers: [sx('ACCEPTED', -5, 'before')] })).toBe('ACCEPTED');
    expect(of({ versions, transmissions, answers: [sx('REJECTED', -5, 'before')] })).toBeNull();
    expect(of({ versions, transmissions, answers: [sx('ACCEPTED', -15, 'first'), sx('REJECTED', -5, 'before')] })).toBeNull();
  });

  it('has its own answer count over any of them', () => {
    expect(of({ versions, transmissions, answers: [sx('REJECTED', 1, 'held'), sx('ACCEPTED', 2, 'before')] })).toBe('REJECTED');
  });

  it('a rejection that may be about a refused change does not undo the release it keeps', () => {
    const withRefused = [...transmissions, sent('refused', 2, 'REJECTED')];
    // As when it was handled first: the entry then says rejected, which must not matter.
    for (const current of [null, 'ACCEPTED', 'REJECTED']) {
      expect(of({ versions, transmissions: withRefused, current, answers: [sx('REJECTED', 3), sx('ACCEPTED', -5, 'before')] })).toBe('ACCEPTED');
    }
  });

  it('still says which version CBP once released', () => {
    expect(releaseOnFile({ versions, pendingId: null, current: null, transmissions, answers: [sx('ACCEPTED', -5, 'before'), sx('REJECTED', 1, 'held')] })).toMatchObject({ version: 'held', released: 'before' });
  });
});
