/**
 * Applying CBP's verdict to an in-bond (docs/specs/native-inbond.md): the
 * filing (and the event, for WP) changes exactly once per transmission,
 * however many times CBP's response is seen. Status notifications (NS)
 * are recorded on the in-bond they name; only a granted diversion (3W)
 * changes anything.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, notifications } = vi.hoisted(() => ({
  prisma: {
    inbondFiling: { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    inbondEvent: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    inbondStatusHistory: { create: vi.fn() },
    cbpTransmission: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
  notifications: { notify: vi.fn() },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../notifications.js', () => ({ notifyIn: async (_db: unknown, event: unknown) => { notifications.notify(event); return () => {}; } }));

import { applyInbondVerdict, applyInbondStatusNotification } from '../inbondVerdicts.js';

const SENT_ADD = {
  id: 'b1', orgId: 'o1', createdById: 'u1', status: 'TRANSMITTED', cbpState: 'NOT_ON_FILE',
  pendingAction: 'ADD', lastTransmissionId: 't1', inbondNumber: '123456782', portOfDestination: '2704',
};
const accepted = { application: 'QT', verdict: 'ACCEPTED' as const, conditions: [], keys: { inbondNumber: '123456782' }, narrative: 'IN-BOND ADDED TO BILL' };
const rejected = {
  application: 'QT', verdict: 'REJECTED' as const, keys: {}, narrative: 'REJECTED',
  conditions: [{ source: 'inbond' as const, code: 'B12', narrative: 'BILL NOT ON FILE', blocking: true, audience: 'filer' as const, reference: 'x' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  prisma.inbondFiling.findUnique.mockResolvedValue(SENT_ADD);
  prisma.inbondFiling.updateMany.mockResolvedValue({ count: 1 });
});

describe('applyInbondVerdict: in-bond add and delete', () => {
  it('authorizes an accepted add, records history and notifies once', async () => {
    await applyInbondVerdict({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1', summary: accepted });
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'b1', pendingAction: 'ADD', lastTransmissionId: 't1' },
      data: { status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null, acceptedAt: expect.any(Date), rejectionReason: null },
    });
    expect(prisma.inbondStatusHistory.create).toHaveBeenCalledTimes(1);
    expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'inbond_accepted', linkUrl: '/inbond/b1' }));
  });

  it('keeps CBP\'s own words on a rejected add', async () => {
    await applyInbondVerdict({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1', summary: rejected });
    const data = prisma.inbondFiling.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: 'REJECTED', rejectedAt: expect.any(Date) });
    expect(JSON.parse(data.rejectionReason).errors[0]).toMatchObject({ code: 'B12', narrative: 'BILL NOT ON FILE' });
    expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'inbond_rejected' }));
  });

  it('cancels on an accepted delete', async () => {
    prisma.inbondFiling.findUnique.mockResolvedValue({ ...SENT_ADD, status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: 'DELETE' });
    await applyInbondVerdict({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1', summary: accepted });
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'CANCELLED', cbpState: 'DELETED', cancelledAt: expect.any(Date) });
  });

  it('ignores a response to an older transmission', async () => {
    await applyInbondVerdict({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't0', summary: accepted });
    expect(prisma.inbondFiling.updateMany).not.toHaveBeenCalled();
  });

  it('does nothing twice: a lost claim writes no history and sends no notification', async () => {
    prisma.inbondFiling.updateMany.mockResolvedValue({ count: 0 });
    await applyInbondVerdict({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1', summary: accepted });
    expect(prisma.inbondStatusHistory.create).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('leaves an information-only or undecided response alone', async () => {
    await applyInbondVerdict({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1', summary: { ...accepted, verdict: 'CONDITIONAL' } });
    expect(prisma.inbondFiling.updateMany).not.toHaveBeenCalled();
  });
});

describe('applyInbondVerdict: events', () => {
  const IN_TRANSIT = { ...SENT_ADD, status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: 'EVENT' };
  const ARRIVAL = { id: 'e1', filingId: 'b1', action: '1', status: 'SENT', transmissionId: 't1', payload: {}, filing: IN_TRANSIT };

  it('arrives the in-bond and accepts the event when CBP accepts the arrival', async () => {
    prisma.inbondEvent.findUnique.mockResolvedValue(ARRIVAL);
    await applyInbondVerdict({ entityType: 'inbond_event', entityId: 'e1', transmissionId: 't1', summary: { ...accepted, application: 'WT' } });
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'b1', pendingAction: 'EVENT', lastTransmissionId: 't1' },
      data: { status: 'ARRIVED', pendingAction: null, arrivedAt: expect.any(Date) },
    });
    expect(prisma.inbondEvent.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'e1' }, data: expect.objectContaining({ status: 'ACCEPTED', respondedAt: expect.any(Date) }),
    }));
  });

  it('rejects the event and leaves the in-bond in transit when CBP rejects it', async () => {
    prisma.inbondEvent.findUnique.mockResolvedValue(ARRIVAL);
    await applyInbondVerdict({ entityType: 'inbond_event', entityId: 'e1', transmissionId: 't1', summary: { ...rejected, application: 'WT' } });
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'AUTHORIZED', pendingAction: null });
    expect(prisma.inbondEvent.update.mock.calls[0][0].data).toMatchObject({ status: 'REJECTED' });
  });
});

describe('applyInbondStatusNotification', () => {
  const ns = (code: string, remarks?: string) => ({
    application: 'NS', verdict: 'INFO' as const, keys: { inbondNumber: '123456782' },
    conditions: [{ source: 'inbond-status' as const, code, narrative: `disposition ${code}`, explanation: remarks, blocking: false, audience: 'filer' as const, reference: 'x' }],
  });
  const AUTH = { ...SENT_ADD, status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null };

  it('records the disposition on the in-bond without changing its status', async () => {
    prisma.inbondFiling.findUnique.mockResolvedValue(AUTH);
    await applyInbondStatusNotification({ filingId: 'b1', summary: ns('1H', 'HOLD') });
    expect(prisma.inbondFiling.update.mock.calls[0][0].data).toMatchObject({ lastDispositionCode: '1H', lastDispositionAt: expect.any(Date) });
    expect(prisma.inbondFiling.update.mock.calls[0][0].data.status).toBeUndefined();
    expect(prisma.inbondStatusHistory.create).toHaveBeenCalledTimes(1);
  });

  it('moves the destination to the diversion port when CBP grants a diversion (3W)', async () => {
    prisma.inbondFiling.findUnique.mockResolvedValue(AUTH);
    prisma.inbondEvent.findFirst.mockResolvedValue({ id: 'e9', action: 'Z', payload: { port: '3901' }, status: 'ACCEPTED' });
    await applyInbondStatusNotification({ filingId: 'b1', summary: ns('3W') });
    expect(prisma.inbondFiling.update.mock.calls[0][0].data).toMatchObject({ portOfDestination: '3901', lastDispositionCode: '3W' });
  });
});
