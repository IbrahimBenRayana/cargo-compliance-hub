import { shownStatus } from '../cbpErrors';
import { describe, it, expect } from 'vitest';
import type { AbiDocument } from '@/api/client';
import { stamp } from '@/components/shipment-detail/summary';
import { summarizeEntry } from '../summary';

const doc = (over: Partial<AbiDocument> = {}) => ({ id: 'e1', status: 'DRAFT', ...over }) as AbiDocument;
const T = '2026-11-10T15:00:00.000Z';

describe('summarizeEntry', () => {
  it('says a draft has not gone anywhere', () => {
    expect(summarizeEntry(doc())).toEqual({ tone: 'calm', title: 'Draft, not sent to CBP yet.', detail: null });
  });
  it('says Sent while CBP has not answered', () => {
    expect(summarizeEntry(doc({ status: 'SENT', sentAt: T }))).toEqual({ tone: 'info', title: 'Sent to CBP. Waiting for the answer.', detail: `Sent ${stamp(T)}.` });
    expect(summarizeEntry(doc({ status: 'SENDING' })).title).toBe('Sending to CBP.');
  });
  it('says accepted, and what CBP said about each part', () => {
    const s = summarizeEntry(doc({ status: 'ACCEPTED', respondedAt: T, entrySummaryStatus: 'ACCEPTED', releaseRequested: true, cargoReleaseStatus: 'ACCEPTED' }));
    expect(s).toEqual({ tone: 'done', title: 'CBP accepted this entry.', detail: `Accepted ${stamp(T)}. Entry summary accepted, cargo release accepted.` });
  });
  it('never calls an entry accepted after CBP rejected its replacement', () => {
    const lastError = JSON.stringify({ action: 'REPLACE', errors: [{ code: '771', narrative: 'X', blocking: true, source: 'entry-summary' }] });
    const s = summarizeEntry(doc({ status: 'ACCEPTED', cbpState: 'ON_FILE', onFileUncertain: true, lastError }));
    expect(s).toMatchObject({ tone: 'urgent', title: 'CBP rejected your replacement.' });
    expect(s.detail).toContain('may have deleted');
    // Whatever the next send leaves in lastError.
    for (const e of [lastError, 'Not sent', null]) expect(shownStatus(doc({ status: 'ACCEPTED', cbpState: 'ON_FILE', onFileUncertain: true, lastError: e }))).toBe('REPLACEMENT_REJECTED');
    expect(shownStatus(doc({ status: 'ACCEPTED', cbpState: 'ON_FILE' }))).toBe('ACCEPTED');
  });
  it('does not mention a release that was never requested', () => {
    expect(summarizeEntry(doc({ status: 'ACCEPTED', respondedAt: T, entrySummaryStatus: 'ACCEPTED' })).detail).toBe(`Accepted ${stamp(T)}. Entry summary accepted.`);
  });
  it('says when a later change is still with CBP', () => {
    expect(summarizeEntry(doc({ status: 'ACCEPTED', pendingAction: 'REPLACE' })).detail).toBe("A replacement sent since is waiting for CBP's answer.");
    expect(summarizeEntry(doc({ status: 'ACCEPTED', pendingAction: 'DELETE' })).detail).toBe("A deletion sent since is waiting for CBP's answer.");
  });
  it('points a rejection at the fix', () => {
    expect(summarizeEntry(doc({ status: 'REJECTED' }))).toEqual({ tone: 'urgent', title: 'CBP rejected this entry.', detail: "CBP's reasons are below. Correct the entry and send it again." });
  });
  it("does not blame the entry when CBP's own system failed", () => {
    const lastError = JSON.stringify({ errors: [{ code: 'ZZZ', narrative: 'ACE System Failure', blocking: true, source: 'entry-summary' }] });
    expect(summarizeEntry(doc({ status: 'REJECTED', lastError }))).toEqual({
      tone: 'urgent', title: "CBP's system failed. This entry was not processed.", detail: 'CBP named no error in the entry. Wait a few minutes, then send it again.',
    });
  });
  it('says when CBP itself cancelled the entry, and why', () => {
    const lastError = 'Cancelled by CBP: ENTRY CANCELLED (no bill match after 30 days)';
    expect(summarizeEntry(doc({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED', lastError }))).toEqual({
      tone: 'urgent', title: 'CBP cancelled this entry.',
      detail: "CBP's reason: no bill match after 30 days. It cannot be changed. File a new entry if the goods still need one.",
    });
    expect(summarizeEntry(doc({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED', lastError: 'Cancelled by CBP: ENTRY CANCELLED' })).detail)
      .toBe('It cannot be changed. File a new entry if the goods still need one.');
  });
  it('says when CBP rejected the entry after accepting it, whatever it said of the release', () => {
    for (const cargoReleaseStatus of [null, 'ACCEPTED', 'REJECTED']) {
      const s = summarizeEntry(doc({ status: 'REJECTED', cbpState: 'ON_FILE', entrySummaryStatus: 'REJECTED', cargoReleaseStatus }));
      expect(s).toMatchObject({ tone: 'urgent', title: 'CBP rejected this entry after accepting it.' });
      expect(s.detail).toContain('2 working days');
    }
  });
  it.each([['CANCELLED', 'CBP cancelled this entry.'], ['INACTIVATED', 'CBP inactivated this entry.']])('says when CBP ended the summary (%s)', (entrySummaryStatus, title) => {
    const s = summarizeEntry(doc({ status: 'CANCELLED', cbpState: 'ON_FILE', entrySummaryStatus }));
    expect(s).toMatchObject({ tone: 'urgent', title });
    expect(s.detail).toContain('cannot be changed');
  });
  it('does not blame CBP for an entry the filer deleted', () => {
    expect(summarizeEntry(doc({ status: 'CANCELLED', cbpState: 'DELETED', entrySummaryStatus: 'CANCELLED' }))?.title).not.toContain('CBP cancelled');
  });
  it('does not call the entry rejected when CBP holds the summary and refused the release', () => {
    expect(summarizeEntry(doc({ status: 'REJECTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: 'REJECTED' }))).toEqual({
      tone: 'urgent', title: 'CBP rejected the cargo release request.',
      detail: "CBP accepted the entry summary. The reasons are below. Correct the entry and send a replacement.",
    });
  });
  it('covers cancelled, and never says cleared or released', () => {
    expect(summarizeEntry(doc({ status: 'CANCELLED' }))).toEqual({ tone: 'calm', title: 'This entry was cancelled.', detail: null });
    for (const status of ['DRAFT', 'SENDING', 'SENT', 'ACCEPTED', 'REJECTED', 'CANCELLED']) {
      expect(JSON.stringify(summarizeEntry(doc({ status: status as AbiDocument['status'], releaseRequested: true, cargoReleaseStatus: 'ACCEPTED' })))).not.toMatch(/cleared|released/i);
    }
  });
});
