/** When a missing answer may be blamed on CBP: only after its queue was emptied. */
import { describe, it, expect } from 'vitest';
import type { PullResult } from '../inbound.js';
import { answersRead, type InboundRun } from '../inboundJob.js';

const pull = (over: Partial<PullResult> = {}): PullResult => ({ batches: [], received: 0, unreadable: 0, emptied: true, stored: 0, duplicates: 0, acked: 0, missing: 0, ...over });
const run = (over: Partial<InboundRun>) => ({ pull: pull(), dispatch: {}, ...over }) as InboundRun;

describe('answersRead', () => {
  it('is true for a queue that was emptied', () => {
    expect(answersRead(run({ pull: pull({ received: 3 }), air: { pull: pull() }, dis: { pull: pull() } }))).toEqual({ abi: true, air: true, dis: true });
  });

  it.each([
    ['the pull failed', null],
    ['there may be more waiting', run({ pull: pull({ received: 3, emptied: false }) })],
    ['a message could not be read', run({ pull: pull({ unreadable: 1 }) })],
  ])('is false when %s', (_why, result) => {
    expect(answersRead(result).abi).toBe(false);
  });

  it('is false for the queue that failed, or was not read, alone', () => {
    expect(answersRead(run({ air: { error: 'queues not configured' } }))).toEqual({ abi: true, air: false, dis: false });
  });
});
