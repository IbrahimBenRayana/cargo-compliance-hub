/** What an air house bill, or a CBP lookup, says after a send is interrupted. */
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeAirBill, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitAirHouse } from '../nativeAirAms.js';
import { airAmsHandler } from '../airAmsVerdicts.js';
import { startNativeManifestQuery } from '../nativeManifestQuery.js';
import { cbpAirTransport, cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../stuckSends.js';

afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());

const later = () => new Date(Date.now() + STUCK_AFTER_MS + 1000);
const billNow = (id: string) => prisma.airHouseWaybill.findUniqueOrThrow({ where: { id } });
const rowsFor = (entityId: string) => prisma.cbpTransmission.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' } });
const eventsFor = (waybillId: string) => prisma.airWaybillEvent.findMany({ where: { waybillId } });
const until = (check: () => Promise<boolean>) => vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 4000 });
/** The process stops here: whatever it was waiting for never comes back. */
const dies = () => new Promise<never>(() => {});

const EARLIER = '11111111-1111-4111-8111-111111111111';
const BEFORE = { lastTransmissionId: EARLIER, wireText: 'EARLIER', sentAt: new Date('2026-12-01') };
const REJECTED = { ...BEFORE, status: 'REJECTED', aceRecord: false, lastAction: 'FRI', lastErrors: [{ code: '021' }] };
const ON_FILE = { ...BEFORE, status: 'ON_FILE', aceRecord: true, lastAction: 'FRI', lastErrors: null };

/** Each message that changes the bill: where it starts and what it says once sent. */
const SENDS = {
  FRI: { was: REJECTED, sent: { status: 'SENT', aceRecord: true, lastAction: 'FRI' }, opts: {} },
  FRC: { was: ON_FILE, sent: { status: 'SENT', aceRecord: true, lastAction: 'FRC' }, opts: { amendment: { code: '03' } } },
  FRX: { was: ON_FILE, sent: { status: 'CANCEL_SENT', aceRecord: true, lastAction: 'FRX' }, opts: { amendment: { code: '03' } } },
} as const;

async function setup(over: Record<string, unknown> = {}) {
  const { org, user } = await makeOrg();
  const { lastErrors, ...rest } = over;
  const bill = await makeAirBill(org.id, user.id, { ...rest, ...(lastErrors ? { lastErrors } : {}) });
  const caller = { waybillId: bill.id, orgId: org.id, userId: user.id, isPlatformAdmin: true };
  return { org, user, bill, caller };
}

/** An answer from CBP naming this bill. */
const answer = (hawb: string, ...bodies: string[][]) => ({
  id: '33333333-3333-4333-8333-333333333333', environment: 'MOCK', application: 'FER', userDataTag: null,
  lines: bodies.map((b) => `\r\n\x01QK ABCDEFG\r\n.WASUSCR 01120000\r\n\x02${['FER', 'ERF/FRI 01120000', `999-12345675-${hawb}`, ...b].join('\r\n')}\r\n\x03`).join('').split('\n'),
});
const REFUSED = ['ERR/000', 'ERR/021'];
const WARNED = ['ERR/134'];

describe.each(Object.keys(SENDS) as Array<keyof typeof SENDS>)('%s', (action) => {
  const { was, sent, opts } = SENDS[action];
  const start = async () => {
    const s = await setup(was);
    return { ...s, run: () => transmitAirHouse(s.caller, action, opts) };
  };

  it('is recorded as sent with its transmission', async () => {
    const { bill, run } = await start();
    expect((await run()).httpStatus).toBe(202);
    const [row] = await rowsFor(bill.id);
    expect(row).toMatchObject({ status: 'SENT', sendProtocol: 2 });
    expect(await billNow(bill.id)).toMatchObject({ ...sent, lastTransmissionId: row.id, lastErrors: null });
  });

  it('is put back exactly when the bridge refuses', async () => {
    const { bill, run } = await start();
    vi.spyOn(cbpAirTransport, 'send').mockRejectedValue(new CbpTransportUnavailableError('down'));
    expect((await run()).httpStatus).toBe(502);
    expect(await billNow(bill.id)).toMatchObject(was);
    expect((await rowsFor(bill.id))[0].status).toBe('FAILED');
  });

  it('is put back exactly when the server dies before the send begins', async () => {
    const { bill, run } = await start();
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce(dies as never);
    void run();
    await until(async () => (await rowsFor(bill.id)).length === 1);
    vi.restoreAllMocks();
    await sweepStuckSends(later());
    expect(await billNow(bill.id)).toMatchObject(was);
    expect((await run()).httpStatus).toBe(202);
  });

  it('waits for CBP, as possibly sent, when the server dies during the send', async () => {
    const { bill, run } = await start();
    const send = vi.spyOn(cbpAirTransport, 'send').mockImplementation(dies);
    void run();
    await until(async () => Boolean((await rowsFor(bill.id))[0]?.sendStartedAt));
    await sweepStuckSends(later());
    expect((await rowsFor(bill.id))[0].status).toBe('UNKNOWN');
    expect(await billNow(bill.id)).toMatchObject(sent);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not stay "sending" when the server dies right after the send', async () => {
    const { bill, run } = await start();
    vi.spyOn(prisma.airHouseWaybill, 'updateMany').mockImplementationOnce(dies as never);
    void run();
    await until(async () => (await rowsFor(bill.id))[0]?.status === 'SENT');
    expect((await billNow(bill.id)).status).toBe('SENDING');
    vi.restoreAllMocks();
    await sweepStuckSends(later());
    expect(await billNow(bill.id)).toMatchObject(sent);
  });

  it('is still reported as sent when the history cannot be written', async () => {
    const { bill, run } = await start();
    vi.spyOn(prisma.airWaybillEvent, 'create').mockRejectedValue(new Error('connection lost'));
    expect((await run()).httpStatus).toBe(202);
    expect(await billNow(bill.id)).toMatchObject(sent);
  });

  it('is sent once when submitted five times at once', async () => {
    const { run } = await start();
    const send = vi.spyOn(cbpAirTransport, 'send');
    const outs = await Promise.all(Array.from({ length: 5 }, run));
    expect(outs.filter((o) => o.httpStatus === 202)).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['cargo details', () => ({ payload: { edited: true } })],
  ['house number', (hawb: string) => ({ hawbNumber: `E${hawb}` })],
])('does not send a bill whose %s changed while it was being built', async (_what, edit) => {
  const { bill, caller } = await setup();
  const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
  vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: never) => {
    await prisma.airHouseWaybill.update({ where: { id: bill.id }, data: edit(bill.hawbNumber) });
    return real(fn);
  }) as never);
  expect((await transmitAirHouse(caller, 'FRI')).httpStatus).toBe(409);
  expect(await rowsFor(bill.id)).toHaveLength(0);
});

describe('an answer that lands during a send', () => {
  /** A bill whose first report CBP has, with an amendment about to go out. */
  async function amending() {
    const s = await setup();
    await transmitAirHouse(s.caller, 'FRI');
    const [first] = await rowsFor(s.bill.id);
    return { ...s, first, amend: () => transmitAirHouse(s.caller, 'FRC', { amendment: { code: '03' } }) };
  }

  it('waits, and is then credited to the message CBP really has', async () => {
    const { bill, first, amend } = await amending();
    const late = answer(bill.hawbNumber, REFUSED);
    vi.spyOn(cbpAirTransport, 'send').mockImplementation(async () => {
      await expect(airAmsHandler(late)).rejects.toThrow(/being sent/);
      throw new CbpTransportUnavailableError('down');
    });
    expect((await amend()).httpStatus).toBe(502);
    expect(await billNow(bill.id)).toMatchObject({ status: 'SENT', lastAction: 'FRI', lastTransmissionId: first.id });
    expect(await airAmsHandler(late)).toMatchObject({ transmissionId: first.id });
    expect(await billNow(bill.id)).toMatchObject({ status: 'REJECTED', aceRecord: false });
  });

  it('also waits while a sent message is not yet on the bill', async () => {
    const { bill, amend } = await amending();
    vi.spyOn(prisma.airHouseWaybill, 'updateMany').mockImplementationOnce(dies as never);
    void amend();
    await until(async () => (await rowsFor(bill.id))[1]?.status === 'SENT');
    vi.restoreAllMocks();
    await expect(airAmsHandler(answer(bill.hawbNumber, WARNED))).rejects.toThrow(/being sent/);
    await sweepStuckSends(later());
    await airAmsHandler(answer(bill.hawbNumber, WARNED));
    expect(await billNow(bill.id)).toMatchObject({ status: 'WARNINGS', lastAction: 'FRC' });
  });

  it('waits during a status question too', async () => {
    const { bill, caller } = await amending();
    vi.spyOn(cbpAirTransport, 'send').mockImplementation(dies);
    void transmitAirHouse(caller, 'FSQ', { fsqCode: '05' });
    await until(async () => Boolean((await rowsFor(bill.id))[1]?.sendStartedAt));
    await expect(airAmsHandler(answer(bill.hawbNumber, ['ERR/999', 'ERR/075']))).rejects.toThrow(/being sent/);
  });

  it('waits when the send takes the bill while the answer is being applied', async () => {
    const { bill } = await amending();
    let applying!: Promise<unknown>;
    await prisma.$transaction(async (tx) => {
      await tx.airHouseWaybill.update({ where: { id: bill.id }, data: { status: 'SENDING' } });
      applying = airAmsHandler(answer(bill.hawbNumber, REFUSED)).then(() => 'applied', (err: Error) => err.message);
      // The answer has read the old status once it is waiting for our lock.
      await until(async () => (await prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length > 0);
    });
    expect(await applying).toMatch(/being sent/);
    expect((await billNow(bill.id)).status).toBe('SENDING');
  });

  it('is applied whole or not at all', async () => {
    const { bill } = await amending();
    const before = (await eventsFor(bill.id)).length;
    const run = answer(bill.hawbNumber, WARNED, WARNED);
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_one_event() RETURNS trigger AS $$ BEGIN
      IF (SELECT count(*) FROM air_waybill_events WHERE waybill_id = NEW.waybill_id AND kind = 'FER') >= 1 THEN RAISE EXCEPTION 'database went away'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER test_one_event BEFORE INSERT ON air_waybill_events FOR EACH ROW EXECUTE FUNCTION test_one_event()');
    try {
      await expect(airAmsHandler(run)).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER test_one_event ON air_waybill_events');
    }
    expect(await billNow(bill.id)).toMatchObject({ status: 'SENT' });
    expect(await eventsFor(bill.id)).toHaveLength(before);
    await airAmsHandler(run);
    expect(await eventsFor(bill.id)).toHaveLength(before + 2);
  });
});

describe('a refusal the sender learns of after the sweeper gave up on it', () => {
  /** The send hangs past the cutoff, the sweeper takes it for sent, then `meanwhile` happens and the bridge says no. */
  async function lateRefusal(meanwhile: (s: Awaited<ReturnType<typeof setup>>) => Promise<unknown> = async () => {}) {
    const s = await setup(REJECTED);
    vi.spyOn(cbpAirTransport, 'send').mockImplementationOnce(async () => {
      await sweepStuckSends(later());
      expect((await billNow(s.bill.id)).status).toBe('SENT');
      await meanwhile(s);
      throw new CbpTransportUnavailableError('down');
    });
    await transmitAirHouse(s.caller, 'FRI');
    expect((await rowsFor(s.bill.id))[0].status).toMatch(/FAILED|CONDITIONAL/);
    return billNow(s.bill.id);
  }

  it('still puts the bill back', async () => {
    expect(await lateRefusal()).toMatchObject(REJECTED);
  });

  it('leaves a bill CBP has answered alone', async () => {
    const after = await lateRefusal((s) => airAmsHandler(answer(s.bill.hawbNumber, WARNED)));
    expect(after).toMatchObject({ status: 'WARNINGS', aceRecord: true });
  });

  it('leaves a bill with a newer message alone', async () => {
    const after = await lateRefusal((s) => transmitAirHouse(s.caller, 'FRC', { amendment: { code: '03' } }));
    expect(after).toMatchObject({ status: 'SENT', lastAction: 'FRC' });
  });
});

describe('the sweeper leaves alone', () => {
  const LONG_AGO = new Date(Date.now() - 10 * 60_000);

  it('a send that began only now, however old its row is', async () => {
    const { bill, caller } = await setup();
    vi.spyOn(cbpAirTransport, 'send').mockImplementation(dies);
    void transmitAirHouse(caller, 'FRI');
    await until(async () => Boolean((await rowsFor(bill.id))[0]?.sendStartedAt));
    await prisma.cbpTransmission.updateMany({ where: { entityId: bill.id }, data: { createdAt: LONG_AGO } });
    await prisma.airHouseWaybill.update({ where: { id: bill.id }, data: { updatedAt: LONG_AGO } });
    await sweepStuckSends();
    expect((await rowsFor(bill.id))[0].status).toBe('QUEUED');
    expect((await billNow(bill.id)).status).toBe('SENDING');
  });

  it('a bill claimed by an earlier version, which still names the message before it', async () => {
    const { org, bill } = await setup();
    const old = await prisma.cbpTransmission.create({
      data: { orgId: org.id, environment: 'MOCK', application: 'FRI', entityType: 'air_house_waybill', entityId: bill.id, filerCode: 'QQQ', userDataTag: `OLD${bill.hawbNumber}`, wireText: 'X', status: 'SENT' } as never,
    });
    await prisma.airHouseWaybill.update({ where: { id: bill.id }, data: { status: 'SENDING', lastTransmissionId: old.id } });
    await sweepStuckSends(later());
    expect((await billNow(bill.id)).status).toBe('SENDING');
  });
});

it('a status question that never left is closed and leaves the bill alone', async () => {
  const { bill, caller } = await setup(ON_FILE);
  vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce(dies as never);
  void transmitAirHouse(caller, 'FSQ', { fsqCode: '05' });
  await until(async () => (await rowsFor(bill.id)).length === 1);
  vi.restoreAllMocks();
  await sweepStuckSends(later());
  expect((await rowsFor(bill.id))[0].status).toBe('FAILED');
  expect(await billNow(bill.id)).toMatchObject(ON_FILE);
});

describe('a bill lookup whose server went away', () => {
  async function lookup() {
    const { org, user } = await makeOrg();
    const query = await prisma.manifestQuery.create({ data: { orgId: org.id, userId: user.id, bolNumber: 'MAEU123456789' } });
    const run = () => startNativeManifestQuery({ queryId: query.id, orgId: org.id, bolNumber: query.bolNumber, request: { type: 'bill', issuerCode: 'MAEU', billNumber: '123456789' } as never });
    return { query, run };
  }
  const queryNow = (id: string) => prisma.manifestQuery.findUniqueOrThrow({ where: { id } });
  const noticesFor = (queryId: string) => prisma.notification.count({ where: { metadata: { path: ['queryId'], equals: queryId } } });

  it('says nothing was sent when it never left', async () => {
    const { query, run } = await lookup();
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce(dies as never);
    void run();
    await until(async () => (await rowsFor(query.id)).length === 1);
    vi.restoreAllMocks();
    await sweepStuckSends(later());
    expect(await queryNow(query.id)).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('Nothing was transmitted') });
    expect(await noticesFor(query.id)).toBe(1);
  });

  it('says CBP has not answered when it left', async () => {
    const { query, run } = await lookup();
    expect((await run()).status).toBe('SENT');
    await sweepStuckSends(later());
    expect(await queryNow(query.id)).toMatchObject({ status: 'timeout' });
    await sweepStuckSends(later());
    expect(await noticesFor(query.id)).toBe(1);
  });

  it('does not close a lookup that is still being sent', async () => {
    const { query, run } = await lookup();
    vi.spyOn(cbpTransport, 'send').mockImplementation(dies);
    void run();
    await until(async () => Boolean((await rowsFor(query.id))[0]?.sendStartedAt));
    const longAgo = new Date(Date.now() - 10 * 60_000);
    await prisma.cbpTransmission.updateMany({ where: { entityId: query.id }, data: { createdAt: longAgo } });
    await prisma.manifestQuery.update({ where: { id: query.id }, data: { createdAt: longAgo } });
    await sweepStuckSends();
    expect((await queryNow(query.id)).status).toBe('pending');
  });

  it('leaves a recent lookup, and one sent through the gateway, alone', async () => {
    const recent = await lookup();
    const gateway = await lookup();
    await prisma.manifestQuery.update({ where: { id: gateway.query.id }, data: { ccRequestId: 'x', createdAt: new Date('2026-12-01') } });
    await sweepStuckSends();
    expect((await queryNow(recent.query.id)).status).toBe('pending');
    expect((await queryNow(gateway.query.id)).status).toBe('pending');
  });
});
