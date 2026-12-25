/** Who is alerted, and when, is proven against a real database in __dbtests__/unanswered.dbtest.ts. */
import { describe, it, expect } from 'vitest';
import { isOverdue, NO_ANSWER_MINUTES } from '../unanswered.js';

const now = new Date('2026-10-22T17:00:00Z');
const ago = (min: number) => new Date(now.getTime() - min * 60_000);

describe('isOverdue', () => {
  it('is true only for a sent transmission with no answer past the limit', () => {
    expect(isOverdue({ status: 'SENT', sentAt: ago(NO_ANSWER_MINUTES + 1) }, now)).toBe(true);
    expect(isOverdue({ status: 'SENT', sentAt: ago(NO_ANSWER_MINUTES - 1) }, now)).toBe(false);
    expect(isOverdue({ status: 'ACCEPTED', sentAt: ago(500) }, now)).toBe(false);
    expect(isOverdue({ status: 'SENT', sentAt: null }, now)).toBe(false);
  });

  it('is never true for a report on an air waybill: CBP answers only what is wrong', () => {
    for (const application of ['FRI', 'FRC', 'FRX']) expect(isOverdue({ status: 'SENT', sentAt: ago(500), application }, now)).toBe(false);
    expect(isOverdue({ status: 'SENT', sentAt: ago(500), application: 'FSQ' }, now)).toBe(true);
  });
});
