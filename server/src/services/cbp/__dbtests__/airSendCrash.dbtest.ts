/** What an air house bill, or a CBP lookup, says after a send is interrupted. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeAirBill, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitAirHouse } from '../nativeAirAms.js';
import { airAmsHandler, applyAirMessage } from '../airAmsVerdicts.js';
import { readMessages } from '../../../abi-engine/airAms/codec.js';
import { parseCamirMessage } from '../../../abi-engine/airAms/parser.js';
import { dispatchPending } from '../dispatcher.js';
import { FSN_GENERAL_EXAM } from '../../../abi-engine/__tests__/fixtures/camirAirAppendixB.js';
import { startNativeManifestQuery } from '../nativeManifestQuery.js';
import { cbpAirTransport, cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../stuckSends.js';

afterEach(async () => {
  vi.restoreAllMocks();
  // An answer one test left waiting must not reach the next one's dispatcher.
  await prisma.cbpInboundMessage.updateMany({ where: { dispatchedAt: null }, data: { dispatchedAt: new Date() } });
});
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

const envelope = (lines: string[]) => `\r\n\x01QK ABCDEFG\r\n.WASUSCR 01120000\r\n\x02${lines.join('\r\n')}\r\n\x03`;
const awb = (hawb: string) => `999-12345675-${hawb}`;
/** Error reports, a customs status and the answer to a status question, all naming this bill. */
const errorReport = (hawb: string, ...bodies: string[][]) => bodies.map((b) => envelope(['FER', 'ERF/FRI 01120000', awb(hawb), ...b])).join('');
const customsStatus = (hawb: string) => envelope(FSN_GENERAL_EXAM.map((l) => (/^\d{3}-\d{8}/.test(l) ? awb(hawb) : l)));
const onFile = (hawb: string) => envelope(['FSC', 'JFKXYZ', awb(hawb), 'ARR/XYZ123/25OCT', 'FSC/10', 'WBL/NRT/T10/K2.125/WIDGETS']);

/** Stored as the queue reader leaves it, for the dispatcher to hand out. */
let received = Date.now();
const receive = (application: string, rawText: string, receivedAt = new Date(received++)) =>
  prisma.cbpInboundMessage.create({ data: { receivedAt, environment: 'MOCK', application, rawText, mqMessageId: randomUUID() } });
const rowOf = async (application: string, text: string) => ({ ...(await receive(application, text)), lines: text.split('\n') });
const answer = (hawb: string, ...bodies: string[][]) => rowOf('FER', errorReport(hawb, ...bodies));
const dispatchAir = () => {
  const waiting = new Set<string>();
  return dispatchPending({ environment: 'MOCK', scope: 'air', handlers: [(row) => airAmsHandler(row, waiting)] });
};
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
    const late = await answer(bill.hawbNumber, REFUSED);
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
    await expect(airAmsHandler(await answer(bill.hawbNumber, WARNED))).rejects.toThrow(/being sent/);
    await sweepStuckSends(later());
    await airAmsHandler(await answer(bill.hawbNumber, WARNED));
    expect(await billNow(bill.id)).toMatchObject({ status: 'WARNINGS', lastAction: 'FRC' });
  });

  it('waits during a status question too', async () => {
    const { bill, caller } = await amending();
    vi.spyOn(cbpAirTransport, 'send').mockImplementation(dies);
    void transmitAirHouse(caller, 'FSQ', { fsqCode: '05' });
    await until(async () => Boolean((await rowsFor(bill.id))[1]?.sendStartedAt));
    await expect(airAmsHandler(await answer(bill.hawbNumber, ['ERR/999', 'ERR/075']))).rejects.toThrow(/being sent/);
    // Waiting is not failing: staff are not told that it could not be applied.
    await dispatchAir();
    expect(await prisma.cbpInboundMessage.findMany({ where: { dispatchedAt: null } })).toMatchObject([{ triedAt: expect.any(Date), failingSince: null }]);
  });

  it('waits when the send takes the bill while the answer is being applied', async () => {
    const { bill } = await amending();
    let applying!: Promise<unknown>;
    await prisma.$transaction(async (tx) => {
      await tx.airHouseWaybill.update({ where: { id: bill.id }, data: { status: 'SENDING' } });
      applying = airAmsHandler(await answer(bill.hawbNumber, REFUSED)).then(() => 'applied', (err: Error) => err.message);
      // The answer has read the old status once it is waiting for our lock.
      await until(async () => (await prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length > 0);
    });
    expect(await applying).toMatch(/being sent/);
    expect((await billNow(bill.id)).status).toBe('SENDING');
  });

  it('is not applied again, to a newer message, when recording it failed', async () => {
    const { bill, caller } = await amending();
    await receive('FER', errorReport(bill.hawbNumber, REFUSED));
    // Applied, and then neither the row nor the error can be written.
    const real = prisma.$transaction.bind(prisma) as (fn: never, options?: never) => Promise<unknown>;
    vi.spyOn(prisma, '$transaction').mockRejectedValue(new Error('database went away')).mockImplementationOnce(real as never);
    vi.spyOn(prisma.cbpInboundMessage, 'update').mockRejectedValue(new Error('database went away'));
    await expect(dispatchAir()).rejects.toThrow('database went away');
    vi.restoreAllMocks();
    expect((await billNow(bill.id)).status).toBe('REJECTED');
    await transmitAirHouse(caller, 'FRI');
    await dispatchAir();
    expect(await billNow(bill.id)).toMatchObject({ status: 'SENT', aceRecord: true });
  });

  it('is applied once when two servers pick it up', async () => {
    const { bill } = await amending();
    const before = (await eventsFor(bill.id)).length;
    const row = await answer(bill.hawbNumber, WARNED);
    await Promise.allSettled([airAmsHandler(row), airAmsHandler(row)]);
    await airAmsHandler(row).catch(() => {});
    expect(await eventsFor(bill.id)).toHaveLength(before + 1);
  });

  it('keeps later answers for the same shipment waiting behind it', async () => {
    const { bill, caller, amend } = await amending();
    await amend();
    vi.spyOn(cbpAirTransport, 'send').mockImplementation(dies);
    void transmitAirHouse(caller, 'FSQ', { fsqCode: '05' });
    await until(async () => Boolean((await rowsFor(bill.id))[2]?.sendStartedAt));
    await receive('FSN', customsStatus(bill.hawbNumber));
    await receive('FER', errorReport(bill.hawbNumber, REFUSED));
    expect(await dispatchAir()).toMatchObject({ failed: 2 });
    await sweepStuckSends(later());
    expect(await dispatchAir()).toMatchObject({ matched: 2 });
    expect((await billNow(bill.id)).status).toBe('REJECTED');
  });

  it.each([['holds later answers back when it fails', 1, 2], ['stops holding them back after an hour', 61, 1]])('%s', async (_what, minutesOld, failed) => {
    const { bill } = await amending();
    await receive('FER', errorReport(bill.hawbNumber, REFUSED), new Date(Date.now() - minutesOld * 60_000));
    await receive('FSN', customsStatus(bill.hawbNumber));
    vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('connection lost'));
    expect(await dispatchAir()).toMatchObject({ failed });
    vi.restoreAllMocks();
    await dispatchAir();
    const kinds = (await prisma.airWaybillEvent.findMany({ where: { waybillId: bill.id, inboundMessageId: { not: null } }, orderBy: { createdAt: 'asc' } })).map((e) => e.kind);
    expect(kinds).toEqual(minutesOld > 60 ? ['FSN', 'FER'] : ['FER', 'FSN']);
  });

  it.each([
    ['FRI', 'UNKNOWN', 'ACCEPTED'], // it shows CBP has the bill
    ['FRC', 'UNKNOWN', 'UNKNOWN'],
    ['FRX', 'UNKNOWN', 'UNKNOWN'],
    ['FSQ', 'SENT', 'SENT'],
  ])('a customs notice about the bill leaves a %s that is %s %s', async (application, status, after) => {
    const { bill, caller, amend } = await amending();
    if (application === 'FRC') await amend();
    else if (application !== 'FRI') await transmitAirHouse(caller, application as 'FRX' | 'FSQ', application === 'FSQ' ? { fsqCode: '05' } : { amendment: { code: '03' } });
    const sent = (await rowsFor(bill.id)).at(-1)!;
    expect(sent.application).toBe(application);
    const { id } = sent;
    await prisma.cbpTransmission.update({ where: { id }, data: { status } });
    await receive('FSN', customsStatus(bill.hawbNumber));
    await dispatchAir();
    expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id } })).status).toBe(after);
    expect(await prisma.airWaybillEvent.count({ where: { waybillId: bill.id, kind: 'FSN' } })).toBe(1);
  });

  it('is not credited to a message found not to have left while it was being applied', async () => {
    const { bill, first } = await amending();
    await prisma.cbpTransmission.update({ where: { id: first.id }, data: { status: 'FAILED' } });
    const row = await answer(bill.hawbNumber, REFUSED);
    const msg = parseCamirMessage(readMessages(row.lines.join('\n'))[0].lines);
    await expect(prisma.$transaction((db) => applyAirMessage(db, { waybillId: bill.id, transmissionId: first.id, inboundMessageId: row.id, msg }))).rejects.toThrow(/being sent/);
    expect((await billNow(bill.id)).status).toBe('SENT');
  });

  it('is applied whole or not at all', async () => {
    const { bill } = await amending();
    const before = (await eventsFor(bill.id)).length;
    const run = await answer(bill.hawbNumber, WARNED, WARNED);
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
    const after = await lateRefusal(async (s) => airAmsHandler(await answer(s.bill.hawbNumber, WARNED)));
    expect(after).toMatchObject({ status: 'WARNINGS', aceRecord: true });
  });

  it('leaves a bill CBP reported on through a status question alone', async () => {
    const after = await lateRefusal(async (s) => {
      await transmitAirHouse(s.caller, 'FSQ', { fsqCode: '05' });
      await airAmsHandler(await rowOf('FSC', onFile(s.bill.hawbNumber)));
    });
    expect(after).toMatchObject({ status: 'ON_FILE', aceRecord: true });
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
});

describe('a bill an earlier version left "sending"', () => {
  /** That version wrote only the status when it claimed; the rest came after the send. */
  async function left(sendStatus: string | null, was: Record<string, unknown> = {}, application = 'FRI') {
    const { org, bill } = await setup(was);
    const row = (status: string, createdAt: Date) => prisma.cbpTransmission.create({
      data: { orgId: org.id, environment: 'MOCK', application, entityType: 'air_house_waybill', entityId: bill.id, filerCode: 'QQQ', awbKey: awb(bill.hawbNumber), userDataTag: randomUUID().slice(0, 21), wireText: 'X', status, createdAt } as never,
    });
    const before = was.aceRecord ? await row('SENT', new Date('2026-12-01')) : null;
    const sent = sendStatus ? await row(sendStatus, new Date()) : null;
    await prisma.airHouseWaybill.update({ where: { id: bill.id }, data: { status: 'SENDING', lastTransmissionId: before?.id ?? null } });
    return { bill, before, sent, settled: async () => { await sweepStuckSends(later()); return billNow(bill.id); } };
  }

  it('is sent when its first report left', async () => {
    const { sent, settled } = await left('SENT', { status: 'REJECTED', lastAction: 'FRI', lastErrors: [{ code: '021' }], wireText: 'EARLIER', sentAt: new Date('2026-12-01') });
    expect(await settled()).toMatchObject({ status: 'SENT', aceRecord: true, lastAction: 'FRI', lastTransmissionId: sent!.id, lastErrors: null, wireText: null, sentAt: sent!.createdAt });
  });

  it('is waiting for its cancellation when that left, or may have', async () => {
    const { sent, settled } = await left('QUEUED', { aceRecord: true, lastAction: 'FRI' }, 'FRX');
    expect(await settled()).toMatchObject({ status: 'CANCEL_SENT', aceRecord: true, lastAction: 'FRX', lastTransmissionId: sent!.id });
  });

  it.each(['FAILED', 'REJECTED', null])('is a draft again when nothing is with CBP (%s)', async (status) => {
    const { settled } = await left(status);
    expect(await settled()).toMatchObject({ status: 'DRAFT', aceRecord: false, lastTransmissionId: null });
  });

  it('is not waiting for a cancellation CBP already refused when the next change never left', async () => {
    const { settled } = await left(null, { aceRecord: true, lastAction: 'FRX' }, 'FRX');
    expect((await settled()).status).toBe('SENT');
  });

  it('is back to its earlier message when only the change never left', async () => {
    const { before, settled } = await left('FAILED', { aceRecord: true, lastAction: 'FRI' });
    expect(await settled()).toMatchObject({ status: 'SENT', aceRecord: true, lastAction: 'FRI', lastTransmissionId: before!.id });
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
