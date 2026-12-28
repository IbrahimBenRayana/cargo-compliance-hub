/**
 * Native in-bond send (docs/specs/native-inbond.md): switches first (rollout,
 * production refusal until CBP certifies us, no pretending without a
 * connection), then lifecycle, filer, our own second notify party, build,
 * an atomic claim and an exactly-once transmit with rollback on FAILED.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, transmit, filer, cfg, envMock } = vi.hoisted(() => ({
  prisma: {
    inbondFiling: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    inbondEvent: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    inbondStatusHistory: { create: vi.fn() },
  },
  transmit: { transmitNative: vi.fn(), afterSend: async (_id: string, record: () => Promise<unknown>) => { await record(); } },
  filer: { loadOrgCbpConfig: vi.fn(), resolveInbondFiler: vi.fn() },
  cfg: { transport: 'mqipt', environment: 'CERT' },
  envMock: { INBOND_NATIVE: 'staff', INBOND_PROD_ENABLED: false, NODE_ENV: 'test' },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../../config/env.js', () => ({ env: envMock }));
vi.mock('../nativeTransmit.js', () => transmit);
vi.mock('../filerIdentity.js', () => filer);
vi.mock('../transport.js', () => ({ cbpTransport: { send: vi.fn() }, cbpTrafficConfig: cfg }));
const SENDER = { siteCode: '1303', idCode: 'S7P', password: 'X' };
const senderMock = vi.hoisted(() => ({ configured: true }));
vi.mock('../sender.js', () => ({
  requireCbpSender: () => SENDER,
  cbpSenderFromEnv: () => (senderMock.configured ? SENDER : null),
}));

import { addBillsAsSent, transmitInbondAdd, transmitInbondDelete, transmitInbondEvent, withOwnNotifyParty } from '../nativeInbond.js';

const PAYLOAD = {
  entryType: '61', inBondNumber: '123456782', carrierCode: 'ABCD', usPortOfDestination: '2704',
  valueDollars: 25000, bondedCarrierId: '12-3456789', btaIndicator: 'N',
  bills: [{ issuerCode: 'ABCD', billNumber: 'BILL00000001' }],
};
const READY = { id: 'b1', orgId: 'o1', status: 'READY', cbpState: 'NOT_ON_FILE', pendingAction: null, entryType: '61', inbondNumber: '123456782', filerCode: null, lastTransmissionId: null, payload: PAYLOAD };
const AUTHORIZED = { ...READY, status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode: 'ABC', lastTransmissionId: 't0' };
const STAFF = { filingId: 'b1', orgId: 'o1', userId: 'u1', isPlatformAdmin: true };

/** The sender takes the record inside its own transaction; this stands in for it. */
const sendReturns = (result: Record<string, unknown>) =>
  transmit.transmitNative.mockImplementation(async (input: any) =>
    (await input.claim.take(prisma, 't1')) ? { id: 't1', userDataTag: 'MCLX', ...result } : { id: 't1', userDataTag: 'MCLX', status: 'NOT_CLAIMED' });

beforeEach(() => {
  vi.clearAllMocks();
  cfg.transport = 'mqipt';
  cfg.environment = 'CERT';
  envMock.INBOND_NATIVE = 'staff';
  envMock.INBOND_PROD_ENABLED = false;
  envMock.NODE_ENV = 'test';
  senderMock.configured = true;
  prisma.inbondFiling.findFirst.mockResolvedValue(READY);
  prisma.inbondFiling.updateMany.mockResolvedValue({ count: 1 });
  prisma.inbondEvent.updateMany.mockResolvedValue({ count: 1 });
  filer.resolveInbondFiler.mockReturnValue({ ok: true, filerCode: 'ABC' });
  sendReturns({ status: 'SENT' });
});

describe('switches', () => {
  it('refuses everyone when the rollout is off', async () => {
    envMock.INBOND_NATIVE = 'off';
    expect((await transmitInbondAdd(STAFF)).body).toMatchObject({ code: 'INBOND_NATIVE_OFF' });
  });

  it('refuses a non-staff user while the rollout is staff only', async () => {
    expect((await transmitInbondAdd({ ...STAFF, isPlatformAdmin: false })).httpStatus).toBe(403);
  });

  it('refuses the production environment until in-bond is certified on our profile', async () => {
    cfg.environment = 'PROD';
    const out = await transmitInbondAdd(STAFF);
    expect(out).toMatchObject({ httpStatus: 503, body: { code: 'INBOND_NOT_CERTIFIED' } });
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('never pretends to send from a production server with no CBP connection', async () => {
    cfg.transport = 'mock';
    envMock.NODE_ENV = 'production';
    expect((await transmitInbondAdd(STAFF)).body).toMatchObject({ code: 'CBP_NOT_CONNECTED' });
  });
});

describe('transmitInbondAdd', () => {
  it('claims the in-bond and sends a QP add under the resolved filer', async () => {
    const out = await transmitInbondAdd(STAFF);
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'b1', pendingAction: null, status: 'READY' },
      data: { status: 'TRANSMITTED', pendingAction: 'ADD', filerCode: 'ABC', rejectionReason: null },
    });
    expect(transmit.transmitNative).toHaveBeenCalledWith(expect.objectContaining({
      application: 'QP', action: 'A', filerCode: 'ABC', entityType: 'inbond_filing', entityId: 'b1', inbondNumber: '123456782',
    }));
    expect(out.httpStatus).toBe(202);
  });

  it('puts our own filer on every bill as second notify party, so CBP sends us status notifications', async () => {
    await transmitInbondAdd(STAFF);
    const wire: string[] = transmit.transmitNative.mock.calls[0][0].buildWire('MCLTAG');
    expect(wire.some((l) => l.startsWith('32') && l.includes('1303ABC'))).toBe(true);
  });

  it('refuses what the lifecycle does not allow', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue({ ...READY, status: 'DRAFT' });
    expect((await transmitInbondAdd(STAFF)).httpStatus).toBe(409);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('refuses when the filer cannot be resolved', async () => {
    filer.resolveInbondFiler.mockReturnValue({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED', message: 'not approved' });
    expect(await transmitInbondAdd(STAFF)).toMatchObject({ httpStatus: 409, body: { code: 'SERVICE_CENTER_NOT_APPROVED' } });
  });

  it('returns the engine\'s field issues when the in-bond cannot be built', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue({ ...READY, payload: { ...PAYLOAD, inBondNumber: '123456789' } });
    const out = await transmitInbondAdd(STAFF);
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'INBOND_DATA_INCOMPLETE' } });
  });

  it('refuses when another send claimed it first', async () => {
    prisma.inbondFiling.updateMany.mockResolvedValue({ count: 0 });
    expect((await transmitInbondAdd(STAFF)).body).toMatchObject({ code: 'INBOND_ALREADY_PENDING' });
  });

  it('says so when the send provably never left, and hands over what to put back', async () => {
    sendReturns({ status: 'FAILED', lastError: 'bridge down' });
    const out = await transmitInbondAdd(STAFF);
    expect(out.httpStatus).toBe(502);
    expect(transmit.transmitNative.mock.calls[0][0].claim.prior).toMatchObject({ kind: 'inbond', filingId: 'b1', status: 'READY', lastTransmissionId: null, filerCode: null });
  });
});

describe('transmitInbondDelete', () => {
  it('sends a whole-in-bond QP delete under the filer CBP accepted it under', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue(AUTHORIZED);
    const out = await transmitInbondDelete(STAFF);
    expect(out.httpStatus).toBe(202);
    expect(transmit.transmitNative).toHaveBeenCalledWith(expect.objectContaining({ application: 'QP', action: 'D', filerCode: 'ABC' }));
    expect(prisma.inbondFiling.updateMany.mock.calls[0][0]).toMatchObject({ where: { status: 'AUTHORIZED', pendingAction: null }, data: { pendingAction: 'DELETE' } });
  });

  it('refuses an in-bond CBP does not hold', async () => {
    expect((await transmitInbondDelete(STAFF)).httpStatus).toBe(409);
  });
});

describe('transmitInbondEvent', () => {
  const EVENT = { id: 'e1', filingId: 'b1', action: '1', status: 'RECORDED', wireText: '10' + '1'.padEnd(78, ' '), transmissionId: null };

  it('sends the recorded event as WP and marks it sent', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue(AUTHORIZED);
    prisma.inbondEvent.findFirst.mockResolvedValue(EVENT);
    const out = await transmitInbondEvent({ ...STAFF, eventId: 'e1' });
    expect(out.httpStatus).toBe(202);
    expect(transmit.transmitNative).toHaveBeenCalledWith(expect.objectContaining({ application: 'WP', action: '1', entityType: 'inbond_event', entityId: 'e1' }));
    expect(prisma.inbondEvent.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 'e1' }, data: { status: 'SENT' } });
  });

  it('refuses an event the entry type does not allow', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue({ ...AUTHORIZED, entryType: '63' });
    prisma.inbondEvent.findFirst.mockResolvedValue(EVENT);
    expect((await transmitInbondEvent({ ...STAFF, eventId: 'e1' })).httpStatus).toBe(409);
  });

  it('refuses an event already accepted by CBP', async () => {
    prisma.inbondFiling.findFirst.mockResolvedValue(AUTHORIZED);
    prisma.inbondEvent.findFirst.mockResolvedValue({ ...EVENT, status: 'ACCEPTED' });
    expect((await transmitInbondEvent({ ...STAFF, eventId: 'e1' })).httpStatus).toBe(409);
  });
});

describe('withOwnNotifyParty', () => {
  it('adds our code once and leaves an existing one alone', () => {
    expect(withOwnNotifyParty([{ issuerCode: 'A', billNumber: 'B' }], '1303ABC')).toEqual({ ok: true, bills: [{ issuerCode: 'A', billNumber: 'B', secondaryNotifyParties: ['1303ABC'] }] });
    const already = [{ issuerCode: 'A', billNumber: 'B', secondaryNotifyParties: ['1303ABC'] }];
    expect(withOwnNotifyParty(already, '1303ABC')).toEqual({ ok: true, bills: already });
  });

  it('refuses when the bill already names four other parties', () => {
    const full = [{ issuerCode: 'A', billNumber: 'B', secondaryNotifyParties: ['W', 'X', 'Y', 'Z'] }];
    expect(withOwnNotifyParty(full, '1303ABC').ok).toBe(false);
  });
});

describe('addBillsAsSent (the wire preview shows what a send puts on the wire)', () => {
  const bills = [{ issuerCode: 'ABCD', billNumber: 'BILL00000001' }];

  it('adds our own filer as second notify party, exactly as the send does', async () => {
    expect(await addBillsAsSent('o1', bills)).toEqual({
      ok: true,
      bills: [{ ...bills[0], secondaryNotifyParties: ['1303ABC'] }],
    });
  });

  it('leaves the bills alone while no filer is set up (the send refuses with the reason)', async () => {
    filer.resolveInbondFiler.mockReturnValue({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED', message: 'not approved' });
    expect(await addBillsAsSent('o1', bills)).toEqual({ ok: true, bills });
  });

  it('leaves the bills alone while this server has no CBP sender identity', async () => {
    senderMock.configured = false;
    expect(await addBillsAsSent('o1', bills)).toEqual({ ok: true, bills });
  });

  it('says so when a bill has no room left for us', async () => {
    const full = [{ ...bills[0], secondaryNotifyParties: ['1', '2', '3', '4'] }];
    expect((await addBillsAsSent('o1', full)).ok).toBe(false);
  });
});
