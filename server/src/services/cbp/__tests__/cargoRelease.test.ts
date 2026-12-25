/** Which stored cargo release answer counts for the summary CBP holds. */
import { describe, it, expect } from 'vitest';
import { releaseForHeld, type ReleaseAnswer } from '../cargoRelease.js';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
const sent = (id: string, minute: number, status = 'SENT') => ({ id, status, createdAt: at(minute) });
let n = 0;
const sx = (verdict: string, minute: number, about: string | null = null): ReleaseAnswer => ({ id: `m${n++}`, verdict, about, receivedAt: at(minute) });
const HELD = sent('held', 0, 'ACCEPTED');
const of = (over: Partial<Parameters<typeof releaseForHeld>[0]>) =>
  releaseForHeld({ heldId: 'held', pendingId: null, current: null, transmissions: [HELD], answers: [], ...over })?.verdict ?? null;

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

it('the newest answer counts, whatever order they are listed in', () => {
  const older = sx('REJECTED', 1, 'held');
  const newer = sx('ACCEPTED', 2, 'held');
  expect(of({ answers: [older, newer] })).toBe('ACCEPTED');
  expect(of({ answers: [newer, older] })).toBe('ACCEPTED');
});

it('an informational message is not an answer', () => {
  expect(of({ answers: [sx('INFO', 1, 'held')] })).toBeNull();
});
