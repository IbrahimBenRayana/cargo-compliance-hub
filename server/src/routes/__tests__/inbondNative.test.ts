/**
 * In-bond routes for native transmission (docs/specs/native-inbond.md):
 * send, cancel, reopen and event send delegate to nativeInbond; recording an
 * event no longer moves the filing (CBP's verdict does) once the switch is on.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, cbp, envMock } = vi.hoisted(() => ({
  prisma: {
    inbondFiling: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    inbondEvent: { create: vi.fn() },
    inbondStatusHistory: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  cbp: { transmitInbondAdd: vi.fn(), transmitInbondDelete: vi.fn(), transmitInbondEvent: vi.fn() },
  envMock: { INBOND_NATIVE: 'staff' },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/env.js', () => ({ env: envMock }));
vi.mock('../../services/cbp/nativeInbond.js', () => cbp);
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../middleware/auth.js', () => ({ authMiddleware: (_q: unknown, _s: unknown, n: () => void) => n() }));
vi.mock('../../middleware/requireCapability.js', () => ({ requireCapability: () => (_q: unknown, _s: unknown, n: () => void) => n() }));

import router from '../inbond.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (path: string, method: string) =>
  (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!.stack.at(-1)!.handle;

const staff = { id: 'u1', orgId: 'o1', role: 'admin', isPlatformAdmin: true };
const res = () => ({ statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json: vi.fn() });
const AUTHORIZED = { id: 'b1', orgId: 'o1', status: 'AUTHORIZED', cbpState: 'ON_FILE', pendingAction: null, entryType: '61', inbondNumber: '123456782', payload: {} };

beforeEach(() => {
  vi.clearAllMocks();
  envMock.INBOND_NATIVE = 'staff';
  prisma.$transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
  prisma.inbondFiling.findFirst.mockResolvedValue(AUTHORIZED);
  prisma.inbondEvent.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'e1', ...data }));
});

describe('send, cancel and event send', () => {
  it('passes the caller to the add and returns its outcome', async () => {
    cbp.transmitInbondAdd.mockResolvedValue({ httpStatus: 202, body: { outcome: 'SENT' } });
    const r = res();
    await handler('/:id/transmit', 'post')({ user: staff, headers: {}, params: { id: 'b1' } }, r, vi.fn());
    expect(cbp.transmitInbondAdd).toHaveBeenCalledWith({ filingId: 'b1', orgId: 'o1', userId: 'u1', isPlatformAdmin: true });
    expect(r.statusCode).toBe(202);
    expect(r.json).toHaveBeenCalledWith({ outcome: 'SENT' });
  });

  it('sends a cancellation as a CBP delete', async () => {
    cbp.transmitInbondDelete.mockResolvedValue({ httpStatus: 409, body: { code: 'INBOND_ACTION_NOT_ALLOWED' } });
    const r = res();
    await handler('/:id/cancel', 'post')({ user: staff, headers: {}, params: { id: 'b1' } }, r, vi.fn());
    expect(r.statusCode).toBe(409);
  });

  it('sends one recorded event', async () => {
    cbp.transmitInbondEvent.mockResolvedValue({ httpStatus: 202, body: {} });
    await handler('/:id/events/:eventId/transmit', 'post')({ user: staff, headers: {}, params: { id: 'b1', eventId: 'e1' } }, res(), vi.fn());
    expect(cbp.transmitInbondEvent).toHaveBeenCalledWith(expect.objectContaining({ filingId: 'b1', eventId: 'e1' }));
  });
});

describe('reopen', () => {
  it('reopens a cancelled in-bond as a draft under the same number', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue({ ...AUTHORIZED, status: 'CANCELLED', cbpState: 'DELETED' });
    prisma.inbondFiling.updateMany.mockResolvedValue({ count: 1 });
    prisma.inbondFiling.findUnique.mockResolvedValue({ id: 'b1', status: 'DRAFT' });
    const r = res();
    await handler('/:id/reopen', 'post')({ user: staff, headers: {}, params: { id: 'b1' } }, r, vi.fn());
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'b1', status: 'CANCELLED', pendingAction: null },
      data: { status: 'DRAFT', wireText: null },
    });
    expect(r.statusCode).toBe(200);
  });

  it('refuses to reopen an in-bond CBP still holds', async () => {
    const r = res();
    await handler('/:id/reopen', 'post')({ user: staff, headers: {}, params: { id: 'b1' } }, r, vi.fn());
    expect(r.statusCode).toBe(409);
    expect(prisma.inbondFiling.updateMany).not.toHaveBeenCalled();
  });
});

describe('recording an event', () => {
  const body = { action: '1', occurredAt: '2026-12-07T15:30:00.000Z', payload: { firmsCode: 'F123', port: '2704' } };

  it('only records it while native sending is on: the filing waits for CBP', async () => {
    const r = res();
    await handler('/:id/events', 'post')({ user: staff, headers: {}, params: { id: 'b1' }, body }, r, vi.fn());
    expect(r.statusCode).toBe(201);
    expect(prisma.inbondEvent.create.mock.calls[0][0].data).toMatchObject({ status: 'RECORDED', action: '1' });
    expect(prisma.inbondFiling.update).not.toHaveBeenCalled();
  });

  it('keeps today\'s local status change when native sending is off', async () => {
    envMock.INBOND_NATIVE = 'off';
    prisma.inbondFiling.update.mockResolvedValue({});
    await handler('/:id/events', 'post')({ user: staff, headers: {}, params: { id: 'b1' }, body }, res(), vi.fn());
    expect(prisma.inbondFiling.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'ARRIVED' } }));
  });
});

describe('building', () => {
  it('refuses to rebuild an in-bond CBP already holds', async () => {
    const r = res();
    await handler('/:id/build', 'post')({ user: staff, headers: {}, params: { id: 'b1' } }, r, vi.fn());
    expect(r.statusCode).toBe(409);
  });
});
