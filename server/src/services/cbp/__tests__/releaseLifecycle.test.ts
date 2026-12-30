import { describe, expect, it } from 'vitest';
import type { StatusNotice } from '../responses.js';
import { afterAnswer, canGiveUp, canSendRelease, isLive, locksEntry, releaseDateFrom, shownStatus, summaryAfter, type ReleaseState } from '../releaseLifecycle.js';

const AT = new Date('2027-03-01T15:00:00Z');
const base: ReleaseState = { status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', acceptedAt: null, givenUpAt: null, releaseDate: null };
const waiting = base;
const neverLeft: ReleaseState = { ...base, status: 'NOT_SENT', pendingAction: null };
const rejected: ReleaseState = { ...base, status: 'REJECTED', pendingAction: null };
const givenUp: ReleaseState = { ...rejected, givenUpAt: AT };
const accepted: ReleaseState = { ...base, status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, acceptedAt: AT };
const released: ReleaseState = { ...accepted, releaseDate: '20270301' };
const cancelled: ReleaseState = { ...accepted, status: 'CANCELLED', cbpState: 'CANCELLED' };
const draft = { status: 'DRAFT', cbpState: 'NOT_ON_FILE', pendingAction: null };

describe('a release before its summary', () => {
  it.each([
    //                 live   locks  sendable  give up  summary: true = certified, false = without, null = refused
    ['none', null, false, false, true, false, true],
    ['never left', neverLeft, false, false, true, false, true],
    ['waiting', waiting, true, true, false, false, null],
    ['rejected', rejected, true, false, true, true, null],
    ['given up', givenUp, false, false, true, false, true],
    ['accepted', accepted, true, true, false, false, false],
    ['released', released, true, true, false, false, false],
    ['cancelled', cancelled, true, true, false, false, null],
  ] as const)('%s', (_name, r, live, locks, sendable, giveUp, certify) => {
    expect(isLive(r)).toBe(live);
    expect(locksEntry(r)).toBe(locks);
    expect(canSendRelease(draft, r).ok).toBe(sendable);
    expect(canGiveUp(r)).toBe(giveUp);
    const summary = summaryAfter(r);
    expect(summary.ok ? summary.certify : null).toBe(certify);
  });

  it('does not go once the summary was sent', () => {
    expect(canSendRelease({ ...draft, status: 'REJECTED' }, null).ok).toBe(true);
    for (const entry of [{ status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD' }, { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null }, { status: 'CANCELLED', cbpState: 'DELETED', pendingAction: null }]) {
      expect(canSendRelease(entry, null).ok).toBe(false);
    }
  });

  it('does not go for an entry rejected on the legacy route: its summary could never follow', () => {
    expect(canSendRelease({ ...draft, status: 'REJECTED', lastTransmissionId: null }, null).ok).toBe(false);
    expect(canSendRelease({ ...draft, status: 'REJECTED', lastTransmissionId: 't1' }, null).ok).toBe(true);
    expect(canSendRelease({ ...draft, lastTransmissionId: null }, null).ok).toBe(true);
  });

  it('cannot be given up once CBP had it', () => {
    expect(canGiveUp({ ...rejected, acceptedAt: AT })).toBe(false);
  });

  it('is only called released with a date from CBP', () => {
    expect([waiting, accepted, released, cancelled].map(shownStatus)).toEqual(['SENT', 'ACCEPTED', 'RELEASED', 'CANCELLED']);
    expect(shownStatus({ ...released, status: 'CANCELLED', cbpState: 'CANCELLED' })).toBe('CANCELLED');
  });
});

describe('afterAnswer', () => {
  it('follows CBP while the release waits', () => {
    expect(afterAnswer(waiting, 'ACCEPTED', AT)).toEqual({ status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, acceptedAt: AT });
    expect(afterAnswer(waiting, 'REJECTED', AT)).toEqual({ status: 'REJECTED', pendingAction: null });
  });
  it('takes an acceptance over whatever we thought', () => {
    for (const r of [rejected, neverLeft, givenUp]) expect(afterAnswer(r, 'ACCEPTED', AT)).toMatchObject({ status: 'ACCEPTED', cbpState: 'ON_FILE' });
  });
  it('ignores a repeated answer, and one after a cancellation', () => {
    expect(afterAnswer(accepted, 'REJECTED', AT)).toBeNull();
    expect(afterAnswer(rejected, 'REJECTED', AT)).toBeNull();
    expect(afterAnswer(neverLeft, 'REJECTED', AT)).toBeNull();
    expect(afterAnswer({ ...cancelled, pendingAction: 'ADD' }, 'ACCEPTED', AT)).toBeNull();
  });
});

describe('releaseDateFrom', () => {
  const notice = (code: string, date: string, time: string, more: Partial<StatusNotice> = {}): StatusNotice => ({ code, date, time, narrative: '', ...more });
  const go = notice('98', '030127', '1000', { releaseDate: '022827' });

  it("takes CBP's release date, not the day of the message", () => {
    expect(releaseDateFrom([notice('97', '022627', '0900'), go])).toBe('20270228');
    expect(releaseDateFrom([])).toBeNull();
    expect(releaseDateFrom([notice('97', '022627', '0900')])).toBeNull();
  });
  it('uses the day of the message when CBP names no date', () => {
    expect(releaseDateFrom([notice('98', '030127', '1000')])).toBe('20270301');
  });
  it('follows an update, a suspension, a removal and a new release', () => {
    const update = notice('22', '030227', '0800', { releaseDate: '022627' });
    expect(releaseDateFrom([go, update])).toBe('20270226');
    expect(releaseDateFrom([go, notice('99', '030227', '0900')])).toBeNull();
    expect(releaseDateFrom([go, notice('29', '030227', '0900')])).toBeNull();
    expect(releaseDateFrom([go, notice('22', '030227', '0900', { releaseOrigin: '99' })])).toBeNull();
    expect(releaseDateFrom([go, notice('99', '030227', '0900'), notice('98', '030327', '0900', { releaseDate: '030327' })])).toBe('20270303');
  });
  it('is not a release on an update alone', () => {
    expect(releaseDateFrom([notice('22', '030227', '0800', { releaseDate: '022627' })])).toBeNull();
  });
  it('reads messages that arrived late or twice in the order CBP sent them, also across a year', () => {
    const suspended = notice('99', '010227', '0900');
    const before = notice('98', '123126', '1000', { releaseDate: '123126' });
    expect(releaseDateFrom([suspended, before, before])).toBeNull();
    expect(releaseDateFrom([notice('22', '030227', '0800', { releaseDate: '022627' }), go])).toBe('20270226');
  });
});
