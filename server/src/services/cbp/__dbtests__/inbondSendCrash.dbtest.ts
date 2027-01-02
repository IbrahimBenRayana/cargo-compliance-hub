/** What an in-bond (and its event) says after a send is interrupted. */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeInbond, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitInbondAdd, transmitInbondDelete, transmitInbondEvent } from '../nativeInbond.js';
import { applyInbondVerdict } from '../inbondVerdicts.js';
import { cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../stuckSends.js';

afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());

const later = () => new Date(Date.now() + STUCK_AFTER_MS + 1000);
const inbondNow = (id: string) => prisma.inbondFiling.findUniqueOrThrow({ where: { id } });
const eventNow = (id: string) => prisma.inbondEvent.findUniqueOrThrow({ where: { id } });
const rowsFor = (entityId: string) => prisma.cbpTransmission.findMany({ where: { entityId } });

// Earlier transmissions, so putting back is not the same as clearing.
const EARLIER = '11111111-1111-4111-8111-111111111111';
const EARLIER_EVENT = '22222222-2222-4222-8222-222222222222';
const REJECTED_BEFORE = { transmissionId: EARLIER_EVENT, status: 'REJECTED', rejectionReason: '{"summary":"CBP SAYS NO"}', respondedAt: new Date('2026-12-02') };
const ON_FILE = { status: 'AUTHORIZED', cbpState: 'ON_FILE', filerCode: 'QQQ', lastTransmissionId: EARLIER };

async function setup(over: Record<string, unknown> = {}) {
  const { org, user } = await makeOrg();
  const inbond = await makeInbond(org.id, user.id, over);
  const caller = { filingId: inbond.id, orgId: org.id, userId: user.id, isPlatformAdmin: true };
  return { inbond, caller };
}
const recordEvent = (filingId: string, over: Record<string, unknown> = {}) =>
  prisma.inbondEvent.create({ data: { filingId, action: '1', payload: {}, wireText: '101'.padEnd(80, ' '), occurredAt: new Date(), ...over } as never });

/** Each way to send, and everything that must be back afterwards. */
const SENDS = {
  add: async () => {
    const was = { status: 'READY', filerCode: 'QQQ', lastTransmissionId: EARLIER, submittedAt: new Date('2026-12-01'), rejectedAt: new Date('2026-12-02'), rejectionReason: 'CBP SAYS NO' };
    const { inbond, caller } = await setup(was);
    return { inbond, was, entityId: inbond.id, run: () => transmitInbondAdd(caller), event: null };
  },
  cancellation: async () => {
    const { inbond, caller } = await setup(ON_FILE);
    return { inbond, was: ON_FILE, entityId: inbond.id, run: () => transmitInbondDelete(caller), event: null };
  },
  'event sent again': async () => {
    const { inbond, caller } = await setup(ON_FILE);
    const event = await recordEvent(inbond.id, REJECTED_BEFORE);
    return { inbond, was: ON_FILE, entityId: event.id, run: () => transmitInbondEvent({ ...caller, eventId: event.id }), event };
  },
};

it('a company approved only for entries sends no new in-bond, and can still close one on file', async () => {
  const entriesOnly = (orgId: string) => prisma.orgCbpConfig.update({ where: { orgId }, data: { inbondApprovedAt: null } });
  const fresh = await setup({ status: 'READY' });
  await entriesOnly(fresh.caller.orgId);
  expect(await transmitInbondAdd(fresh.caller)).toMatchObject({ httpStatus: 409, body: { code: 'INBOND_NOT_APPROVED' } });
  expect(await rowsFor(fresh.inbond.id)).toEqual([]);
  expect((await inbondNow(fresh.inbond.id)).status).toBe('READY');
  const onFile = await setup(ON_FILE);
  await entriesOnly(onFile.caller.orgId);
  expect((await transmitInbondDelete(onFile.caller)).httpStatus).toBe(202);
});

describe.each(Object.keys(SENDS) as Array<keyof typeof SENDS>)('%s', (kind) => {
  it('is recorded as sent with its transmission', async () => {
    const { inbond, entityId, run } = await SENDS[kind]();
    expect((await run()).httpStatus).toBe(202);
    const row = (await rowsFor(entityId))[0];
    expect(row).toMatchObject({ status: 'SENT', sendProtocol: 2 });
    expect((await inbondNow(inbond.id)).lastTransmissionId).toBe(row.id);
  });

  it('is put back exactly when the bridge refuses', async () => {
    const { inbond, was, entityId, run, event } = await SENDS[kind]();
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(new CbpTransportUnavailableError('down'));
    expect((await run()).httpStatus).toBe(502);
    expect(await inbondNow(inbond.id)).toMatchObject({ ...was, pendingAction: null });
    if (event) expect(await eventNow(event.id)).toMatchObject(REJECTED_BEFORE);
    expect((await rowsFor(entityId))[0].status).toBe('FAILED');
  });

  it('keeps CBP\'s answer when it settled before we could put anything back', async () => {
    const { inbond, entityId, run, event } = await SENDS[kind]();
    let settled: unknown;
    vi.spyOn(cbpTransport, 'send').mockImplementation(async () => {
      const row = (await rowsFor(entityId))[0];
      await applyInbondVerdict({ entityType: row.entityType!, entityId, transmissionId: row.id, summary: { application: 'QT', verdict: 'ACCEPTED', conditions: [], keys: {}, narrative: '' } as never });
      settled = [await inbondNow(inbond.id), event && await eventNow(event.id)];
      throw new CbpTransportUnavailableError('down');
    });
    await run();
    expect([await inbondNow(inbond.id), event && await eventNow(event.id)]).toEqual(settled);
    expect((await inbondNow(inbond.id)).pendingAction).toBeNull();
  });

  it('is put back exactly when the server dies before the send begins', async () => {
    const { inbond, was, entityId, run, event } = await SENDS[kind]();
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce((() => new Promise(() => {})) as never);
    void run();
    await vi.waitFor(async () => expect(await rowsFor(entityId)).toHaveLength(1), { timeout: 5000 });
    vi.mocked(prisma.cbpTransmission.updateMany).mockRestore();
    await sweepStuckSends(later());
    expect(await inbondNow(inbond.id)).toMatchObject({ ...was, pendingAction: null });
    if (event) expect(await eventNow(event.id)).toMatchObject(REJECTED_BEFORE);
    expect((await run()).httpStatus).toBe(202);
  });

  it('keeps waiting, as unknown, when the server dies during the send', async () => {
    const { inbond, entityId, run, event } = await SENDS[kind]();
    vi.spyOn(cbpTransport, 'send').mockImplementation(() => new Promise(() => {}));
    void run();
    await vi.waitFor(async () => expect((await rowsFor(entityId))[0]?.sendStartedAt).toBeTruthy(), { timeout: 5000 });
    await sweepStuckSends(later());
    expect((await rowsFor(entityId))[0].status).toBe('UNKNOWN');
    expect((await inbondNow(inbond.id)).pendingAction).not.toBeNull();
    if (event) expect((await eventNow(event.id)).status).toBe('SENT');
    expect((await run()).httpStatus).toBe(409);
  });

  it('is still reported as sent when the history cannot be written', async () => {
    const { run } = await SENDS[kind]();
    vi.spyOn(prisma.inbondStatusHistory, 'create').mockRejectedValue(new Error('connection lost'));
    expect((await run()).httpStatus).toBe(202);
  });

  it('is sent once when submitted five times at once', async () => {
    const { run } = await SENDS[kind]();
    const send = vi.spyOn(cbpTransport, 'send');
    const outs = await Promise.all(Array.from({ length: 5 }, run));
    expect(outs.filter((o) => o.httpStatus === 202)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

it('does not send an in-bond edited while it was being built', async () => {
  const { inbond, caller } = await setup();
  const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
  vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: never) => {
    await prisma.inbondFiling.update({ where: { id: inbond.id }, data: { payload: { edited: true } } });
    return real(fn);
  }) as never);
  expect((await transmitInbondAdd(caller)).httpStatus).toBe(409);
  expect(await rowsFor(inbond.id)).toHaveLength(0);
});

it('an event that is no longer sendable leaves the in-bond untouched', async () => {
  const { inbond, caller } = await setup(ON_FILE);
  const event = await recordEvent(inbond.id);
  const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
  vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: never) => {
    await prisma.inbondEvent.update({ where: { id: event.id }, data: { status: 'ACCEPTED' } });
    return real(fn);
  }) as never);
  expect((await transmitInbondEvent({ ...caller, eventId: event.id })).httpStatus).toBe(409);
  expect(await inbondNow(inbond.id)).toMatchObject({ pendingAction: null, lastTransmissionId: EARLIER });
  expect((await eventNow(event.id)).status).toBe('ACCEPTED');
});
