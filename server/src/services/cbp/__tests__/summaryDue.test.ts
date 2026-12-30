import { describe, expect, it } from 'vitest';
import { summaryDueDate, workingDaysLeft } from '../summaryDue.js';

describe('summaryDueDate', () => {
  it.each([
    ['a plain Monday: two weeks later', '2027-03-01T15:00:00Z', '20270315'],
    ['a Friday', '2027-03-05T15:00:00Z', '20270319'],
    ['a Saturday counts from Monday', '2027-03-06T15:00:00Z', '20270319'],
    ['over New Year, a Friday', '2026-12-31T15:00:00Z', '20270115'],
    ['over Martin Luther King Day', '2027-01-08T15:00:00Z', '20270125'],
    ['over Christmas on a Saturday, observed Friday, and New Year', '2027-12-20T15:00:00Z', '20280105'],
  ])('%s', (_name, released, due) => {
    expect(summaryDueDate(new Date(released))).toBe(due);
  });

  it('uses the day in Eastern time, in winter and in summer', () => {
    // 03:30 UTC on March 2 is still March 1 in New York.
    expect(summaryDueDate(new Date('2027-03-02T03:30:00Z'))).toBe('20270315');
    expect(summaryDueDate(new Date('2027-03-02T05:30:00Z'))).toBe('20270316');
    // Summer: midnight Eastern is 04:00 UTC.
    expect(summaryDueDate(new Date('2027-08-03T03:59:00Z'))).toBe(summaryDueDate(new Date('2027-08-02T15:00:00Z')));
    expect(summaryDueDate(new Date('2027-08-03T04:01:00Z'))).not.toBe(summaryDueDate(new Date('2027-08-02T15:00:00Z')));
  });
});

describe('workingDaysLeft', () => {
  it.each([
    ['2027-03-01T15:00:00Z', 10],
    ['2027-03-12T15:00:00Z', 1],
    ['2027-03-14T15:00:00Z', 1],
    ['2027-03-15T23:00:00Z', 0],
    ['2027-03-16T15:00:00Z', -1],
    ['2027-03-18T15:00:00Z', -3],
  ])('at %s: %i', (now, left) => {
    expect(workingDaysLeft('20270315', new Date(now))).toBe(left);
  });

  it('is late on the Saturday after a Friday due date', () => {
    expect(workingDaysLeft('20270319', new Date('2027-03-20T15:00:00Z'))).toBe(-1);
  });
});
