/**
 * BUG-043: what each CBP status notice (SO60 code) does to an entry.
 * Only "entry cancelled" (23) changes the entry; the rest are alerts.
 * SX stays the only source of the release verdict.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, notify } = vi.hoisted(() => ({
  prisma: { abiDocument: { findUnique: vi.fn(), update: vi.fn() }, cargoRelease: { updateMany: vi.fn() }, $transaction: vi.fn() },
  notify: vi.fn(),
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../notifications.js', () => ({ notifyOrThrow: notify, notifyIn: async (_db: unknown, event: unknown) => { notify(event); return () => {}; } }));
vi.mock('../../../config/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { applyEntryStatusNotice } from '../entryStatusNotices.js';
import type { ResponseSummary } from '../responses.js';

const DOC = {
  id: 'd1', orgId: 'o1', entryNumber: 'S7P00006102', entryType: '01', mbolNumber: 'MAEU123', status: 'ACCEPTED',
  cbpState: 'ON_FILE', pendingAction: null, entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED', releaseRequested: true,
};
const so = (...notices: ResponseSummary['notices'] & object): ResponseSummary => ({
  application: 'SO', verdict: 'INFO', conditions: [], keys: { entryNumber: 'S7P00006102' }, notices,
});
const n = (code: string, narrative: string, extra: object = {}) => ({ code, date: '102426', time: '0000', narrative, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  prisma.abiDocument.findUnique.mockResolvedValue({ ...DOC });
  prisma.abiDocument.update.mockResolvedValue({});
  prisma.$transaction.mockImplementation(async (run: (tx: typeof prisma) => unknown) => run(prisma));
});

describe('applyEntryStatusNotice', () => {
  it('warns the entry\'s people, once, when CBP will cancel the entry in 7 days', async () => {
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('25', 'ENTRY WILL BE CANCELLED IN 7 DAYS')) });
    expect(prisma.abiDocument.update).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    const e = notify.mock.calls[0][0];
    expect(e).toMatchObject({
      kind: 'entry_cbp_notice',
      audience: { orgId: 'o1', roles: ['OPERATOR', 'ADMIN', 'OWNER'] },
      title: 'CBP will cancel entry S7P00006102',
      linkUrl: '/abi-documents/d1',
      abiDocumentId: 'd1',
      dedupeKey: expect.stringMatching(/^so_d1_25_1024260000_/),
    });
    expect(e.message).toMatch(/Oct 31, 2026/);
    expect(e.message).toMatch(/MAEU123/);
  });

  it('marks the entry cancelled and alerts when CBP cancels it', async () => {
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('26', 'NO BILL MATCH AFTER 30 DAYS'), n('23', 'ENTRY CANCELLED')) });
    expect(prisma.abiDocument.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { cargoReleaseStatus: 'CANCELLED', status: 'CANCELLED', pendingAction: null, lastError: 'Cancelled by CBP: ENTRY CANCELLED (no bill match after 30 days)' },
    });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({ title: 'CBP cancelled entry S7P00006102', dedupeKey: expect.stringMatching(/^so_d1_23_1024260000_/) });
    expect(notify.mock.calls[0][0].message).toBe('CBP cancelled entry S7P00006102 (bill MAEU123) because of no bill match after 30 days. It cannot be changed; file a new entry if the goods still need one.');
  });

  it('does not warn about a cancellation that already happened', async () => {
    prisma.abiDocument.findUnique.mockResolvedValue({ ...DOC, status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' });
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('25', 'ENTRY WILL BE CANCELLED IN 7 DAYS')) });
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not cancel the same entry twice', async () => {
    prisma.abiDocument.findUnique.mockResolvedValue({ ...DOC, status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' });
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('23', 'ENTRY CANCELLED')) });
    expect(prisma.abiDocument.update).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('alerts on a hold or exam without changing the release status', async () => {
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('03', 'PENDING INTENSIVE EXAM')) });
    expect(prisma.abiDocument.update).not.toHaveBeenCalled();
    expect(notify.mock.calls[0][0]).toMatchObject({ title: 'CBP hold on entry S7P00006102' });
    expect(notify.mock.calls[0][0].message).toMatch(/PENDING INTENSIVE EXAM/);
  });

  it('says which document CBP wants', async () => {
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('96', 'DOCUMENT REQUIRED', { documentType: 'CI    ' })) });
    expect(notify.mock.calls[0][0]).toMatchObject({ title: 'CBP needs a document for entry S7P00006102' });
    expect(notify.mock.calls[0][0].message).toMatch(/document type CI/);
  });

  it('gives CBP\'s reason when it rejects a cancellation request', async () => {
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: { ...so(n('87', 'CANCELLATION REQUEST REJECTED')), reason: 'MERCHANDISE RELEASED' } });
    expect(notify.mock.calls[0][0]).toMatchObject({ title: 'CBP rejected a request on entry S7P00006102' });
    expect(notify.mock.calls[0][0].message).toMatch(/MERCHANDISE RELEASED/);
  });

  it('records release and informational notices without an alert', async () => {
    await applyEntryStatusNotice({ number: null, docId: 'd1', summary: so(n('98', 'RELEASED'), n('26', 'NO BILL MATCH AFTER 30 DAYS'), n('97', 'ADMISSIBLE')) });
    expect(prisma.abiDocument.update).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does nothing for an entry that no longer exists', async () => {
    prisma.abiDocument.findUnique.mockResolvedValue(null);
    await applyEntryStatusNotice({ number: null, docId: 'gone', summary: so(n('23', 'ENTRY CANCELLED')) });
    expect(notify).not.toHaveBeenCalled();
  });
});
