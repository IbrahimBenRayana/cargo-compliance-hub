/** The next deadline of an in-bond (docs/specs/native-inbond.md, P2-1). */
import { describe, expect, it } from 'vitest';
import { inbondDeadline as deadlineAt, type DeadlineFacts } from '../inbondDeadline.js';

const NOON = (day: string) => new Date(`${day}T17:00:00Z`); // noon in New York
/** On the day CBP authorized it, unless told otherwise. */
const inbondDeadline = (f: DeadlineFacts, today = '2027-01-04') => deadlineAt(f, NOON(today));
const event = (action: string, status: string, day: string) => ({ action, status, occurredAt: NOON(day) });
const facts = (over: Partial<DeadlineFacts> = {}): DeadlineFacts => ({
  entryType: '61', status: 'AUTHORIZED', cbpState: 'ON_FILE', firstAuthorizedAt: NOON('2027-01-04'), importMode: null, events: [], ...over,
});

describe('in transit', () => {
  it.each(['61', '62'])('a %s arrives within 30 days of CBP\'s first authorization', (entryType) => {
    expect(inbondDeadline(facts({ entryType }))).toEqual({ kind: 'TRANSIT', due: '20270203' });
  });

  it('counts the Eastern day: 9 in the evening in New York is not tomorrow', () => {
    expect(inbondDeadline(facts({ firstAuthorizedAt: new Date('2027-01-05T02:00:00Z') }))!.due).toBe('20270203');
  });

  it('has no limit in a pipeline', () => {
    expect(inbondDeadline(facts({ importMode: '70' }))).toBeNull();
  });

  it('is not extended by a diversion or a transfer CBP accepted', () => {
    expect(inbondDeadline(facts({ events: [event('Z', 'ACCEPTED', '2027-01-10'), event('A', 'ACCEPTED', '2027-01-11')] }))!.due).toBe('20270203');
  });

  it('a 63 is exported within 15 days instead', () => {
    expect(inbondDeadline(facts({ entryType: '63' }))).toEqual({ kind: 'EXPORT', due: '20270119' });
  });
});

describe('an event CBP has not accepted', () => {
  it.each(['RECORDED', 'REJECTED', 'SENT'])('%s: is reported within 2 business days', (status) => {
    expect(inbondDeadline(facts({ events: [event('1', status, '2027-01-12')] }))).toEqual({ kind: 'REPORT', due: '20270114' });
  });

  it('skips the weekend and a federal holiday', () => {
    // Friday Jan 15; Monday the 18th is Martin Luther King Jr. Day.
    expect(inbondDeadline(facts({ events: [event('1', 'RECORDED', '2027-01-15')] }))!.due).toBe('20270120');
  });

  it('counts for the export of an arrived in-bond too', () => {
    const events = [event('1', 'ACCEPTED', '2027-01-11'), event('5', 'RECORDED', '2027-01-13')];
    expect(inbondDeadline(facts({ entryType: '62', status: 'ARRIVED', events }))).toEqual({ kind: 'REPORT', due: '20270115' });
  });

  it('counts the oldest one when several wait', () => {
    const events = [event('2', 'RECORDED', '2027-01-13'), event('2', 'RECORDED', '2027-01-11')];
    expect(inbondDeadline(facts({ events }))!.due).toBe('20270113');
  });

  it('gives way to a nearer transit limit', () => {
    expect(inbondDeadline(facts({ events: [event('1', 'RECORDED', '2027-02-02')] }))).toEqual({ kind: 'TRANSIT', due: '20270203' });
  });

  it('does not hide the arrival for good when nobody sends it', () => {
    const stuck = facts({ events: [event('A', 'RECORDED', '2027-01-06')] }); // report by Jan 8, arrive by Feb 3
    expect(inbondDeadline(stuck, '2027-01-08')!.kind).toBe('REPORT');
    expect(inbondDeadline(stuck, '2027-01-26')!.kind).toBe('REPORT');
    expect(inbondDeadline(stuck, '2027-01-27')).toEqual({ kind: 'TRANSIT', due: '20270203' });
    expect(inbondDeadline(stuck, '2027-02-05')!.kind).toBe('TRANSIT');
  });

  it('does not count when a later one of the same kind was accepted: it replaced it', () => {
    const events = [event('1', 'REJECTED', '2027-01-11'), event('1', 'ACCEPTED', '2027-01-12')];
    expect(inbondDeadline(facts({ entryType: '62', status: 'ARRIVED', events }))).toEqual({ kind: 'EXPORT', due: '20270127' });
  });
});

describe('arrived', () => {
  const events = [event('2', 'ACCEPTED', '2027-01-11'), event('2', 'ACCEPTED', '2027-01-13')];
  it('a 62 is exported within 15 days of its last arrival', () => {
    expect(inbondDeadline(facts({ entryType: '62', status: 'ARRIVED', events }))).toEqual({ kind: 'EXPORT', due: '20270128' });
  });
  it('a 61 is entered within 15 days of its last arrival', () => {
    expect(inbondDeadline(facts({ status: 'ARRIVED', events }))).toEqual({ kind: 'ENTRY', due: '20270128' });
  });
  it('without an accepted arrival there is nothing to count from', () => {
    expect(inbondDeadline(facts({ status: 'ARRIVED' }))).toBeNull();
  });
});

describe('nothing is due', () => {
  it.each(['DRAFT', 'READY', 'TRANSMITTED', 'REJECTED', 'CANCELLED', 'EXPORTED'])('%s', (status) => {
    expect(inbondDeadline(facts({ status, cbpState: status === 'EXPORTED' ? 'ON_FILE' : 'NOT_ON_FILE' }))).toBeNull();
  });
  it('for an event on an in-bond CBP does not hold', () => {
    expect(inbondDeadline(facts({ status: 'DRAFT', cbpState: 'NOT_ON_FILE', events: [event('1', 'RECORDED', '2027-01-12')] }))).toBeNull();
  });
  it('without knowing when CBP authorized it', () => {
    expect(inbondDeadline(facts({ firstAuthorizedAt: null }))).toBeNull();
  });
});
