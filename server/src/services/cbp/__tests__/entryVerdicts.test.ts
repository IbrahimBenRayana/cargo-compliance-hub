/** Entry verdicts (native go-live 4.2): AX + SX settle the entry; side effects once. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, n, w, b, log } = vi.hoisted(() => ({
  prisma: {
    abiDocument: { findUnique: vi.fn(), update: vi.fn() },
    cbpInboundMessage: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    shipmentCharge: { findUnique: vi.fn() },
    cbpTransmission: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  n: { notify: vi.fn() }, w: { emitWebhook: vi.fn() }, b: { billShipment: vi.fn() },
  log: { warn: vi.fn() },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../../config/logger.js', () => ({ default: log }));
vi.mock('../../notifications.js', () => ({ notifyOrThrow: n.notify, notifyIn: async (_db: unknown, event: unknown) => { n.notify(event); return () => {}; } }));
vi.mock('../../webhooks.js', () => w);
vi.mock('../../shipmentBilling.js', () => b);

import { Prisma } from '@prisma/client';
import { applyCargoRelease, applyEntryVerdict } from '../entryVerdicts.js';

const SENT = { id: 'd1', orgId: 'o1', status: 'SENT', cbpState: 'NOT_ON_FILE', pendingAction: 'ADD', entrySummaryStatus: null, cargoReleaseStatus: null, releaseRequested: true, lastTransmissionId: 't1', entryNumber: 'ABC12345676', mbolNumber: 'M', entryType: '01', filingId: null };
const ax = (verdict: 'ACCEPTED' | 'REJECTED') => ({ application: 'AX', verdict, conditions: [], keys: {} });
const sx = (verdict: 'ACCEPTED' | 'REJECTED') => ({ application: 'SX', verdict, conditions: [], keys: {} });

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run(prisma));
  prisma.cbpInboundMessage.findMany.mockResolvedValue([]);
  // One row that keeps what is written to it, and remembers which acceptances are still to announce.
  let row: object | null = null;
  owed = [];
  prisma.abiDocument.findUnique.mockImplementation(async () => row);
  prisma.abiDocument.update.mockImplementation(async ({ data }: { data: object }) => (row = { ...row, ...data }));
  prisma.cbpTransmission.findMany.mockImplementation(async ({ where }: { where: { acceptanceOwed?: boolean } }) => (where.acceptanceOwed ? owed.map((id) => ({ id })) : []));
  prisma.cbpTransmission.updateMany.mockImplementation(async ({ where, data }: { where: { id: string }; data: { acceptanceOwed: boolean } }) => { owed = data.acceptanceOwed ? [...owed, where.id] : []; return { count: 1 }; });
  given = (doc) => { row = doc; };
});
let owed: string[] = [];
let given: (doc: object) => void;
/** CBP's release answer to t1, stored and then handled. */
const releaseArrives = (summary: object) => {
  prisma.cbpInboundMessage.findMany.mockResolvedValue([{ id: 'm1', parsed: summary, receivedAt: new Date(), userDataTag: null, transmissionId: 't1' }]);
  return applyCargoRelease({ docId: 'd1', messageId: 'm1' });
};

describe('applyEntryVerdict', () => {
  it('an accepted summary alone does not accept a release-certified entry', async () => {
    given(SENT);
    await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
    expect(prisma.abiDocument.update.mock.calls[0][0].data).toMatchObject({ entrySummaryStatus: 'ACCEPTED', status: 'SENT', cbpState: 'ON_FILE' });
    expect(b.billShipment).not.toHaveBeenCalled();
  });

  it('an accepted summary clears what an unconfirmed send left behind', async () => {
    given({ ...SENT, lastError: 'The connection timed out' });
    await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
    expect(prisma.abiDocument.update.mock.calls[0][0].data.lastError).toBeNull();
  });

  it('the release then accepts the entry, notifies and bills once', async () => {
    given({ ...SENT, pendingAction: null, cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
    await releaseArrives(sx('ACCEPTED'));
    expect(prisma.abiDocument.update.mock.calls[0][0].data.status).toBe('ACCEPTED');
    expect(n.notify).toHaveBeenCalledOnce();
    expect(b.billShipment).toHaveBeenCalledWith({ abiDocumentId: 'd1' }, 'o1');
  });

  it('a rejected summary rejects the entry and records CBP\'s reasons', async () => {
    given(SENT);
    await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: { ...ax('REJECTED'), conditions: [{ code: '204', narrative: 'Prelim Stmt Date is Sat, Sun, or Hol' }] } as never });
    const data = prisma.abiDocument.update.mock.calls[0][0].data;
    expect(data.status).toBe('REJECTED');
    expect(JSON.parse(data.lastError).errors[0].code).toBe('204');
    expect(b.billShipment).not.toHaveBeenCalled();
  });

  it('names the error that rejected the entry, not the CTPAT warning CBP sent beside it', async () => {
    given(SENT);
    const conditions = [
      { code: '894', narrative: 'PARTY NOT CTPAT VALIDATED', blocking: false },
      { code: '204', narrative: 'Prelim Stmt Date is Sat, Sun, or Hol', blocking: true },
    ];
    await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: { ...ax('REJECTED'), conditions } as never });
    expect(n.notify.mock.calls[0][0].message).toMatch(/Prelim Stmt Date/);
    expect(n.notify.mock.calls[0][0].message).not.toMatch(/CTPAT/);
  });

  describe('a rejected change to an entry CBP already holds', () => {
    const ON_FILE = { ...SENT, cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' };
    const refused = { ...ax('REJECTED'), conditions: [{ code: '204', narrative: 'Prelim Stmt Date is Sat, Sun, or Hol' }] };

    it.each(['REPLACE', 'DELETE'])('records that it was the %s CBP rejected', async (action) => {
      given({ ...ON_FILE, pendingAction: action });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(JSON.parse(prisma.abiDocument.update.mock.calls[0][0].data.lastError)).toMatchObject({ action, errors: [{ code: '204' }] });
    });

    it('tells people a rejected replace was rejected, never accepted', async () => {
      given({ ...ON_FILE, pendingAction: 'REPLACE' });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      const event = n.notify.mock.calls[0][0];
      expect(event.kind).toBe('entry_rejected');
      expect(event.title).toBe('Entry Replace Rejected by CBP');
      expect(event.message).toContain('Prelim Stmt Date is Sat, Sun, or Hol');
      // CBP may delete the accepted summary when it rejects the replacement (AX usage note c).
      expect(event.message).toContain('CBP may have deleted the version it accepted before');
      expect(event.message).not.toContain('stays on file');
      expect(event.severity).toBe('critical');
      expect(event.audience).toEqual({ orgId: 'o1', roles: ['OPERATOR', 'ADMIN', 'OWNER'] });
      expect(w.emitWebhook).toHaveBeenCalledWith('o1', 'entry.rejected', expect.objectContaining({ abiDocumentId: 'd1', action: 'REPLACE', onFile: null }));
      expect(w.emitWebhook).not.toHaveBeenCalledWith('o1', 'entry.accepted', expect.anything());
    });

    it('tells people a rejected delete was rejected, never accepted', async () => {
      given({ ...ON_FILE, pendingAction: 'DELETE' });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(n.notify.mock.calls[0][0]).toMatchObject({ kind: 'entry_rejected', title: 'Entry Delete Rejected by CBP' });
      expect(w.emitWebhook).toHaveBeenCalledWith('o1', 'entry.rejected', expect.objectContaining({ action: 'DELETE', onFile: true }));
    });

    it('still speaks up while the cargo release is outstanding', async () => {
      given({ ...ON_FILE, pendingAction: 'REPLACE', cargoReleaseStatus: null });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(prisma.abiDocument.update.mock.calls[0][0].data.status).toBe('SENT');
      expect(n.notify.mock.calls[0][0].kind).toBe('entry_rejected');
    });

    it('an accepted replace still reads as accepted', async () => {
      given({ ...ON_FILE, pendingAction: 'REPLACE' });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
      expect(n.notify.mock.calls[0][0].kind).toBe('entry_accepted');
    });
  });

  describe('what the row holds after CBP answers a replace', () => {
    const ACCEPTED_PAYLOAD = { entryNumber: 'ABC-1234567-6', ior: { name: 'ACCEPTED IOR' }, entryType: '01', modeOfTransport: '40' };
    const EDITED_PAYLOAD = { entryNumber: 'ABC-1234567-6', ior: { name: 'EDITED IOR' }, entryType: '01', modeOfTransport: '40' };
    const IN_FLIGHT = {
      ...SENT, cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: null, releaseRequested: true,
      pendingAction: 'REPLACE', payload: EDITED_PAYLOAD, acceptedVersion: { payload: ACCEPTED_PAYLOAD, releaseRequested: false }, rejectedPayload: null,
    };
    const refused = { ...ax('REJECTED'), conditions: [{ code: '204', narrative: 'Prelim Stmt Date is Sat, Sun, or Hol' }] };

    it('a rejected replace puts back what CBP holds and keeps the edits to fix and resend', async () => {
      given(IN_FLIGHT);
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(prisma.abiDocument.update.mock.calls[0][0].data).toMatchObject({
        payload: ACCEPTED_PAYLOAD, iorName: 'ACCEPTED IOR', rejectedPayload: EDITED_PAYLOAD,
      });
    });

    it('resending what CBP already holds does not overwrite the kept edits', async () => {
      given({ ...IN_FLIGHT, payload: { ...ACCEPTED_PAYLOAD }, rejectedPayload: EDITED_PAYLOAD });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(prisma.abiDocument.update.mock.calls[0][0].data).not.toHaveProperty('rejectedPayload');
    });

    it('a rejected replace also undoes a release request CBP never accepted', async () => {
      given(IN_FLIGHT);
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(prisma.abiDocument.update.mock.calls[0][0].data).toMatchObject({ releaseRequested: false, status: 'ACCEPTED' });
    });

    it('an entry accepted before without a release is not announced again when that replace is rejected', async () => {
      given(IN_FLIGHT);
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(n.notify.mock.calls.map(([event]) => event.kind)).toEqual(['entry_rejected']);
      expect(b.billShipment).not.toHaveBeenCalled();
    });

    const flagAfter = async (row: object, verdict: 'ACCEPTED' | 'REJECTED') => {
      given({ ...IN_FLIGHT, ...row });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: (verdict === 'REJECTED' ? refused : ax(verdict)) as never });
      return prisma.abiDocument.update.mock.calls[0][0].data.onFileUncertain;
    };
    it('marks the entry when CBP may have deleted it', async () => expect(await flagAfter({}, 'REJECTED')).toBe(true));
    it('does not doubt it over a rejected delete', async () => expect(await flagAfter({ pendingAction: 'DELETE', onFileUncertain: false }, 'REJECTED')).toBe(false));
    it('keeps the mark through a rejected delete', async () => {
      expect(await flagAfter({ pendingAction: 'DELETE', onFileUncertain: true }, 'REJECTED')).toBe(true);
      expect(JSON.stringify(n.notify.mock.calls[0][0])).toContain('may have deleted it already');
    });
    it('clears it once CBP accepts a summary or a delete', async () => {
      expect(await flagAfter({ onFileUncertain: true }, 'ACCEPTED')).toBe(false);
      prisma.abiDocument.update.mockClear();
      expect(await flagAfter({ pendingAction: 'DELETE', onFileUncertain: true }, 'ACCEPTED')).toBe(false);
    });

    it('an accepted replace becomes the version to fall back to', async () => {
      given({ ...IN_FLIGHT, rejectedPayload: { iorName: 'OLDER ATTEMPT' } });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
      const data = prisma.abiDocument.update.mock.calls[0][0].data;
      expect(data.acceptedVersion).toEqual({ payload: EDITED_PAYLOAD, releaseRequested: true, transmissionId: 't1', acceptedAt: expect.any(String) });
      expect(data.rejectedPayload).toBe(Prisma.DbNull);
      expect(data).not.toHaveProperty('payload');
    });

    it('an accepted add is the first version to fall back to', async () => {
      given({ ...SENT, payload: ACCEPTED_PAYLOAD });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
      expect(prisma.abiDocument.update.mock.calls[0][0].data.acceptedVersion).toEqual({ payload: ACCEPTED_PAYLOAD, releaseRequested: true, transmissionId: 't1', acceptedAt: expect.any(String) });
    });

    it('a rejected add stores no accepted version', async () => {
      given({ ...SENT, payload: EDITED_PAYLOAD });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      const data = prisma.abiDocument.update.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('acceptedVersion');
      expect(data).not.toHaveProperty('rejectedPayload');
    });

    it('a rejected delete leaves the data alone', async () => {
      given({ ...IN_FLIGHT, pendingAction: 'DELETE' });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      const data = prisma.abiDocument.update.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('payload');
      expect(data).not.toHaveProperty('rejectedPayload');
    });

    it('a cargo release verdict never moves the accepted version', async () => {
      given({ ...IN_FLIGHT, pendingAction: null });
      await releaseArrives(sx('ACCEPTED'));
      expect(prisma.abiDocument.update.mock.calls[0][0].data).not.toHaveProperty('acceptedVersion');
    });

    it('with no accepted version on record (sent before this was kept) it warns and leaves the row', async () => {
      given({ ...IN_FLIGHT, acceptedVersion: null });
      await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: refused as never });
      expect(prisma.abiDocument.update.mock.calls[0][0].data).not.toHaveProperty('payload');
      expect(log.warn).toHaveBeenCalledOnce();
    });
  });

  it('ignores a response for an older transmission', async () => {
    given({ ...SENT, lastTransmissionId: 't2' });
    await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
    expect(prisma.abiDocument.update).not.toHaveBeenCalled();
  });

  it('announces and bills an acceptance once, however often CBP repeats it', async () => {
    given({ ...SENT, pendingAction: null, cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
    await releaseArrives(sx('ACCEPTED'));
    await releaseArrives(sx('ACCEPTED'));
    expect(n.notify).toHaveBeenCalledOnce();
    expect(b.billShipment).toHaveBeenCalledOnce();
  });

  it('never says "rejected" when CBP accepted a replacement for an entry whose earlier release it rejected', async () => {
    given({ ...SENT, cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: 'REJECTED', pendingAction: 'REPLACE' });
    await applyEntryVerdict({ docId: 'd1', transmissionId: 't1', summary: ax('ACCEPTED') as never });
    expect(n.notify).not.toHaveBeenCalled();
    expect(w.emitWebhook).not.toHaveBeenCalled();
  });
});
