import { describe, expect, it } from 'vitest';
import { cbpDay, endOfEasternDay, summaryDueDate, workingDaysLeft } from '../summaryDue.js';

describe('summaryDueDate', () => {
  it.each([
    ['a plain Monday: two weeks later', '20270301', '20270315'],
    ['a Friday', '20270305', '20270319'],
    ['a Saturday counts from Monday', '20270306', '20270319'],
    ['over New Year, a Friday', '20261231', '20270115'],
    ['over Martin Luther King Day', '20270108', '20270125'],
    ['over Christmas on a Saturday, observed Friday, and New Year', '20271220', '20280105'],
  ])('%s', (_name, released, due) => {
    expect(summaryDueDate(released)).toBe(due);
  });

  it('refuses anything but a day', () => {
    expect(() => summaryDueDate('030127')).toThrow();
    expect(() => summaryDueDate('20270230')).toThrow();
  });
});

describe('cbpDay', () => {
  it("reads CBP's release date as the day it names, whatever the time zone here", () => {
    expect(cbpDay('030127')).toBe('20270301');
    expect(cbpDay('123126')).toBe('20261231');
  });
  it.each(['', '      ', '000000', '023027', '20270301'])('%j is no date', (raw) => expect(cbpDay(raw)).toBeUndefined());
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

  it('counts in Eastern days', () => {
    // 03:30 UTC on March 16 is still March 15 in New York; in summer midnight there is 04:00 UTC.
    expect(workingDaysLeft('20270315', new Date('2027-03-16T03:30:00Z'))).toBe(0);
    expect(workingDaysLeft('20270315', new Date('2027-03-16T04:30:00Z'))).toBe(-1);
    expect(workingDaysLeft('20270301', new Date('2027-03-02T04:30:00Z'))).toBe(0);
  });

  it('is late on the Saturday after a Friday due date', () => {
    expect(workingDaysLeft('20270319', new Date('2027-03-20T15:00:00Z'))).toBe(-1);
  });
});

describe('endOfEasternDay', () => {
  it.each([
    ['in winter', '20270115', '2027-01-16T04:59:59.999Z'],
    ['in summer', '20270701', '2027-07-02T03:59:59.999Z'],
    ['when the clocks went forward', '20270314', '2027-03-15T03:59:59.999Z'],
    ['when they went back', '20271107', '2027-11-08T04:59:59.999Z'],
  ])('%s', (_name, day, at) => expect(endOfEasternDay(day).toISOString()).toBe(at));
});
