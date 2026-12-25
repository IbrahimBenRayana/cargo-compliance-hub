/** What a filing says after its send is interrupted at each step. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { transmitIsfNative } from '../nativeIsf.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { cbpTransport } from '../transport.js';
import { CbpTransportUnavailableError } from '../guardedTransport.js';
import { STUCK_AFTER_MS, sweepStuckSends } from '../stuckSends.js';
import { applyEntryVerdict } from '../entryVerdicts.js';
import { businessKeyHandler } from '../transmissionHandlers.js';
import { applyEntryStatusNotice } from '../entryStatusNotices.js';
import * as responses from '../responses.js';

afterEach(async () => {
  vi.restoreAllMocks();
  // Nothing owed by one test may be picked up by the next one's sweep.
  await prisma.cbpTransmission.updateMany({ data: { undoFollowUp: null } });
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_refuse_insert ON cbp_transmissions');
});
afterAll(() => prisma.$disconnect());

/** The database stops accepting transmission rows, as if it went away at that moment. */
async function transmissionRowCannotBeWritten() {
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION test_refuse_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'database went away'; END; $$ LANGUAGE plpgsql`,
  );
  await prisma.$executeRawUnsafe('CREATE TRIGGER test_refuse_insert BEFORE INSERT ON cbp_transmissions FOR EACH ROW EXECUTE FUNCTION test_refuse_insert()');
}

describe('a normal send', () => {
  it('records the ISF as sent, with its transmission', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const out = await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    expect(out).toMatchObject({ httpStatus: 202, body: { outcome: 'SENT' } });
    const after = await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } });
    expect(after).toMatchObject({ status: 'submitted', pendingAction: 'ADD' });
    expect(await prisma.cbpTransmission.findUnique({ where: { id: after.lastTransmissionId! } })).toMatchObject({ status: 'SENT', entityId: isf.id });
  });

  it('records the entry as sent, with its transmission', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const out = await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true });
    expect(out).toMatchObject({ httpStatus: 202, body: { outcome: 'SENT' } });
    const after = await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } });
    expect(after).toMatchObject({ status: 'SENT', pendingAction: 'ADD' });
    expect(await prisma.cbpTransmission.findUnique({ where: { id: after.lastTransmissionId! } })).toMatchObject({ status: 'SENT', entityId: entry.id });
  });
});

describe('the transmission row cannot be written', () => {
  it('leaves the ISF a draft, not "submitted" with nothing sent', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    await transmissionRowCannotBeWritten();
    await expect(transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } })).toMatchObject({ status: 'draft', pendingAction: null, lastTransmissionId: null });
  });

  it('leaves the entry a draft, not "sent" with nothing sent', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const send = vi.spyOn(cbpTransport, 'send');
    await transmissionRowCannotBeWritten();
    await expect(transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: 'DRAFT', pendingAction: null, lastTransmissionId: null });
  });
});

const later = () => new Date(Date.now() + STUCK_AFTER_MS + 1000);
const isfNow = (id: string) => prisma.filing.findUniqueOrThrow({ where: { id } });
const entryNow = (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } });
const rowsFor = (entityId: string) => prisma.cbpTransmission.findMany({ where: { entityId } });
/** The process dies here: this promise never settles, so nothing after it runs. */
const dies = () => new Promise<never>(() => {});
const until = (check: () => Promise<boolean>) => vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 5000 });

describe('the server dies before the send begins', () => {
  /** Hold the "send has begun" write, as a crash between the two steps would. */
  const dieBeforeStart = () =>
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce((() => dies()) as never);

  it('puts the ISF back and lets it be sent once more', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    dieBeforeStart();
    void transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    await until(async () => (await rowsFor(isf.id)).length === 1);
    vi.mocked(prisma.cbpTransmission.updateMany).mockRestore();

    await sweepStuckSends();
    expect(await isfNow(isf.id), 'a live send is left alone').toMatchObject({ status: 'submitted' });

    await sweepStuckSends(later());
    expect(await isfNow(isf.id)).toMatchObject({ status: 'draft', pendingAction: null, lastTransmissionId: null });
    expect((await rowsFor(isf.id))[0].status).toBe('FAILED');

    const again = await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    expect(again.httpStatus).toBe(202);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('puts an amended entry back on its accepted version, still answering to the earlier send', async () => {
    const { org, user, filerCode } = await makeOrg();
    const entry = await makeEntry(org.id, user.id, filerCode);
    const args = { docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true };
    await transmitEntryNative({ ...args, action: 'ADD' });
    const first = (await entryNow(entry.id)).lastTransmissionId;
    const onFile = { status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, entrySummaryStatus: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' };
    await prisma.abiDocument.update({ where: { id: entry.id }, data: onFile });

    dieBeforeStart();
    void transmitEntryNative({ ...args, action: 'REPLACE' });
    await until(async () => (await rowsFor(entry.id)).length === 2);
    vi.mocked(prisma.cbpTransmission.updateMany).mockRestore();
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject({ ...onFile, lastTransmissionId: first });
  });
});

describe('the server dies after the send begins', () => {
  it('calls the outcome unknown and keeps the ISF waiting: CBP may have it', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    vi.spyOn(cbpTransport, 'send').mockImplementation(dies);
    void transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    await until(async () => Boolean((await rowsFor(isf.id))[0]?.sendStartedAt));
    await sweepStuckSends(later());
    expect((await rowsFor(isf.id))[0].status).toBe('UNKNOWN');
    expect(await isfNow(isf.id)).toMatchObject({ status: 'submitted', pendingAction: 'ADD' });
    expect((await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })).httpStatus).toBe(409);
  });

  it('never assumes a row from an earlier version was not sent', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    await prisma.filing.update({ where: { id: isf.id }, data: { lastTransmissionId: id } });
    await prisma.cbpTransmission.create({
      data: { id, orgId: org.id, environment: 'MOCK', application: 'SF', entityType: 'filing', entityId: isf.id, filerCode: 'S7P', userDataTag: 'MCL0F8FAD5BD9CB469FA1', wireText: 'X' },
    });
    await sweepStuckSends(later());
    expect(await prisma.cbpTransmission.findUnique({ where: { id } })).toMatchObject({ status: 'UNKNOWN' });
    expect(await isfNow(isf.id)).toMatchObject({ pendingAction: 'ADD' });
  });
});

describe('races', () => {
  it('a sender that was swept can no longer send', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    const real = prisma.cbpTransmission.updateMany.bind(prisma.cbpTransmission);
    // The sweeper gets in exactly between the claim and the start of the send.
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce((async (args: never) => {
      await sweepStuckSends(later());
      return real(args);
    }) as never);
    const out = await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    expect(out.httpStatus).toBe(502);
    expect(send).not.toHaveBeenCalled();
    expect(await isfNow(isf.id)).toMatchObject({ status: 'draft', pendingAction: null });
  });

  it('ten submits at once send one ISF', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    const outs = await Promise.all(Array.from({ length: 10 }, () => transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })));
    expect(outs.filter((o) => o.httpStatus === 202)).toHaveLength(1);
    expect(outs.filter((o) => o.httpStatus === 409)).toHaveLength(9);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await rowsFor(isf.id)).toHaveLength(1);
  });

  it('two sweepers settle a row once', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    vi.spyOn(prisma.cbpTransmission, 'updateMany').mockImplementationOnce((() => dies()) as never);
    void transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    await until(async () => (await rowsFor(isf.id)).length === 1);
    vi.mocked(prisma.cbpTransmission.updateMany).mockRestore();
    const [a, b] = await Promise.all([sweepStuckSends(later()), sweepStuckSends(later())]);
    expect(a.returned + b.returned).toBe(1);
  });
});

describe('the bridge refuses', () => {
  it('puts the ISF back in the same step as the failure', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(new CbpTransportUnavailableError('down'));
    const out = await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    expect(out.httpStatus).toBe(502);
    expect(await isfNow(isf.id)).toMatchObject({ status: 'draft', pendingAction: null, lastTransmissionId: null });
    expect((await rowsFor(isf.id))[0]).toMatchObject({ status: 'FAILED', lastError: 'down' });
  });
});

describe('the evidence', () => {
  it('sends exactly the wire it stored, and freezes how the send began', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    const send = vi.spyOn(cbpTransport, 'send');
    await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    const row = (await rowsFor(isf.id))[0];
    expect(send.mock.calls[0][0].join('\n')).toBe(row.wireText);
    await expect(prisma.cbpTransmission.update({ where: { id: row.id }, data: { sendStartedAt: new Date() } })).rejects.toThrow(/write-once/);
    await expect(prisma.cbpTransmission.update({ where: { id: row.id }, data: { priorState: {} } })).rejects.toThrow(/write-once/);
  });
});

const refusal = () => new CbpTransportUnavailableError('down');

describe('a send that never left puts the record back exactly', () => {
  it('a resent rejected ISF keeps CBP\'s reasons', async () => {
    const { org, user } = await makeOrg();
    const was = { status: 'rejected', submittedAt: new Date('2026-12-01'), rejectedAt: new Date('2026-12-02'), rejectionReason: 'CBP SAYS NO' };
    const isf = await makeIsf(org.id, user.id, was);
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(refusal());
    await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
    expect(await isfNow(isf.id)).toMatchObject({ ...was, pendingAction: null });
  });

  it('a resent rejected entry keeps CBP\'s reasons', async () => {
    const { org, user, filerCode } = await makeOrg();
    const was = { status: 'REJECTED', entrySummaryStatus: 'REJECTED', lastError: '{"summary":"CBP SAYS NO"}' };
    const entry = await makeEntry(org.id, user.id, filerCode, was);
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(refusal());
    await transmitEntryNative({ docId: entry.id, orgId: org.id, userId: user.id, action: 'ADD', acknowledgeWarnings: true });
    expect(await entryNow(entry.id)).toMatchObject({ ...was, pendingAction: null });
  });

  it('an accepted entry does not look as if CBP refused a change', async () => {
    const { entry, args } = await heldEntry({ status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' });
    vi.spyOn(cbpTransport, 'send').mockRejectedValue(refusal());
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect(await entryNow(entry.id)).toMatchObject({ status: 'ACCEPTED', lastError: null });
  });
});

/** An entry whose summary CBP holds, sent earlier as transmission `first`. */
async function heldEntry(over: Record<string, unknown>) {
  const { org, user, filerCode } = await makeOrg();
  const entry = await makeEntry(org.id, user.id, filerCode);
  const args = { docId: entry.id, orgId: org.id, userId: user.id, acknowledgeWarnings: true };
  await transmitEntryNative({ ...args, action: 'ADD' });
  const { lastTransmissionId } = await entryNow(entry.id);
  await prisma.abiDocument.update({
    where: { id: entry.id },
    data: {
      cbpState: 'ON_FILE', pendingAction: null, entrySummaryStatus: 'ACCEPTED',
      acceptedVersion: { payload: entry.payload, releaseRequested: true, transmissionId: lastTransmissionId } as never, ...over,
    },
  });
  return { entry, args, first: lastTransmissionId! };
}

const sx = (verdict: 'ACCEPTED' | 'REJECTED', narrative = '') => ({ application: 'SX', verdict, conditions: [], keys: {}, narrative }) as never;
const store = (transmissionId: string, parsed: never, dispatchedAt: Date | null = new Date()) =>
  prisma.cbpTransmission.findUniqueOrThrow({ where: { id: transmissionId } }).then((t) =>
    prisma.cbpInboundMessage.create({
      data: { environment: 'MOCK', application: 'SX', rawText: 'SX', mqMessageId: randomUUID(), transmissionId, matchedEntityType: 'abi_document', matchedEntityId: t.entityId, parsed, dispatchedAt },
    }));
const acceptedNotices = (abiDocumentId: string) => prisma.notification.count({ where: { abiDocumentId, type: { contains: 'accepted' } } });

describe('a cargo release that lands during a change that never left', () => {
  const waiting = { status: 'SENT', cargoReleaseStatus: null };
  const released = { status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED', pendingAction: null };
  const sendThatNeverLeaves = (during: () => Promise<unknown>) =>
    vi.spyOn(cbpTransport, 'send').mockImplementation(async () => { await during(); throw refusal(); });

  it('is kept, and announced once', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    sendThatNeverLeaves(async () => {
      await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
      expect(await entryNow(entry.id)).toMatchObject({ cargoReleaseStatus: 'ACCEPTED', pendingAction: 'REPLACE' });
    });
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect(await entryNow(entry.id)).toMatchObject({ ...released, lastTransmissionId: first });
    await store(first, sx('ACCEPTED'));
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
    expect(await acceptedNotices(entry.id)).toBe(1);
  });

  it.each(['tagged', 'untagged'])('is kept when an earlier change had been rejected (%s release)', async (kind) => {
    const { entry, args, first } = await heldEntry(waiting);
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    const rejected = (await entryNow(entry.id)).lastTransmissionId!;
    await applyEntryVerdict({ docId: entry.id, transmissionId: rejected, summary: { application: 'AX', verdict: 'REJECTED', conditions: [], keys: {}, narrative: 'NO' } as never });
    sendThatNeverLeaves(async () => (kind === 'tagged'
      ? applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') })
      : store((await entryNow(entry.id)).lastTransmissionId!, sx('ACCEPTED'))));
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect(await entryNow(entry.id)).toMatchObject({ ...released, lastTransmissionId: rejected });
  });

  it('is applied when it came without our tag and was filed under the unsent change', async () => {
    const { entry, args } = await heldEntry(waiting);
    sendThatNeverLeaves(async () => store((await entryNow(entry.id)).lastTransmissionId!, sx('ACCEPTED')));
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  it('is applied by the sweeper when it was still being handled at the time', async () => {
    const { entry, args } = await heldEntry(waiting);
    let message = '';
    sendThatNeverLeaves(async () => { message = (await store((await entryNow(entry.id)).lastTransmissionId!, sx('ACCEPTED'), null)).id; });
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    await sweepStuckSends(later());
    expect(await entryNow(entry.id), 'waits for the message being handled').toMatchObject(waiting);
    await prisma.cbpInboundMessage.update({ where: { id: message }, data: { dispatchedAt: new Date() } });
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  it('keeps a rejection with CBP\'s reason', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    sendThatNeverLeaves(() => applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('REJECTED', 'HOLD') }));
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect(await entryNow(entry.id)).toMatchObject({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED', lastError: expect.stringContaining('HOLD') });
  });

  it('an older rejection never comes back over a newer release', async () => {
    const { entry, args, first } = await heldEntry({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED', lastError: 'OLD' });
    await store(first, sx('REJECTED', 'OLD'), new Date(Date.now() - 60_000));
    sendThatNeverLeaves(async () => {});
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect(await entryNow(entry.id)).toMatchObject({ status: 'REJECTED', lastError: 'OLD' });
    // The new verdict is applied, but its message is not recorded yet when the sweeper runs.
    await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  /** Undo a change that never left; returns its transmission id. */
  async function unsentChange(entryId: string, args: Parameters<typeof transmitEntryNative>[0] | Omit<Parameters<typeof transmitEntryNative>[0], 'action'>, during: (id: string) => Promise<unknown> = async () => {}) {
    let id = '';
    sendThatNeverLeaves(async () => { id = (await entryNow(entryId)).lastTransmissionId!; await during(id); });
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    return id;
  }

  it('a newer release applied while the sweeper runs is not replaced by the older one', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    const unsent = await unsentChange(entry.id, args);
    await store(unsent, sx('REJECTED', 'OLD'));
    const real = prisma.cbpInboundMessage.findMany.bind(prisma.cbpInboundMessage);
    vi.spyOn(prisma.cbpInboundMessage, 'findMany').mockImplementationOnce((async (q: never) => {
      await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
      return real(q);
    }) as never);
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
    expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: unsent } })).undoFollowUp, 'looks again next time').not.toBeNull();
    await store(first, sx('ACCEPTED'));
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  it('two unsent changes in a row: the first one\'s old answer does not come back', async () => {
    const { entry, args } = await heldEntry(waiting);
    await unsentChange(entry.id, args, (id) => store(id, sx('REJECTED', 'OLD')));
    await unsentChange(entry.id, args, (id) => store(id, sx('ACCEPTED')));
    expect(await entryNow(entry.id)).toMatchObject(released);
    const rejections = () => prisma.cbpTransmission.count({ where: { entityId: entry.id, undoFollowUp: { not: null } } });
    const seen: string[] = [];
    const real = prisma.abiDocument.updateMany.bind(prisma.abiDocument);
    vi.spyOn(prisma.abiDocument, 'updateMany').mockImplementation(((q: { data: { status?: string } }) => { seen.push(String(q.data.status)); return real(q as never); }) as never);
    await sweepStuckSends(later());
    expect(seen).not.toContain('REJECTED');
    expect(await rejections()).toBe(0);
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  it('an untagged release goes to the summary CBP holds when a later change was rejected', async () => {
    const { entry, args } = await heldEntry(waiting);
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    const rejected = (await entryNow(entry.id)).lastTransmissionId!;
    await prisma.cbpTransmission.update({ where: { id: rejected }, data: { status: 'REJECTED' } });
    await applyEntryVerdict({ docId: entry.id, transmissionId: rejected, summary: { application: 'AX', verdict: 'REJECTED', conditions: [], keys: {}, narrative: 'NO' } as never });
    await unsentChange(entry.id, args);
    const { entryNumber } = await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: rejected } });
    vi.spyOn(responses, 'summarizeResponse').mockReturnValue({ ...(sx('ACCEPTED') as object), keys: { entryNumber } } as never);
    await businessKeyHandler({ id: 'm', environment: 'MOCK', application: 'SX', userDataTag: null, lines: [] });
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  /** A change CBP refused, as the tagged response handler leaves it. */
  async function refusedChange(entryId: string, args: Omit<Parameters<typeof transmitEntryNative>[0], 'action'>) {
    vi.restoreAllMocks();
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    const id = (await entryNow(entryId)).lastTransmissionId!;
    await prisma.cbpTransmission.update({ where: { id }, data: { status: 'REJECTED' } });
    await applyEntryVerdict({ docId: entryId, transmissionId: id, summary: { application: 'AX', verdict: 'REJECTED', conditions: [], keys: {}, narrative: 'NO' } as never });
    return id;
  }

  it('a release rejection for a refused change does not touch the accepted entry', async () => {
    const accepted = { status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' };
    const { entry, args } = await heldEntry(accepted);
    const refused = await refusedChange(entry.id, args);
    const { entryNumber } = await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: refused } });
    vi.spyOn(responses, 'summarizeResponse').mockReturnValue({ ...(sx('REJECTED') as object), keys: { entryNumber } } as never);
    const match = await businessKeyHandler({ id: 'm', environment: 'MOCK', application: 'SX', userDataTag: null, lines: [] });
    expect(match).toMatchObject({ transmissionId: refused });
    expect(await entryNow(entry.id)).toMatchObject(accepted);
    // Nor when it arrives during a later change that never leaves.
    await unsentChange(entry.id, args, (id) => store(id, sx('REJECTED')));
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(accepted);
  });

  it('a release rejection filed under a second unsent change after a refusal does not undo the entry either', async () => {
    const accepted = { status: 'ACCEPTED', cargoReleaseStatus: 'ACCEPTED' };
    const { entry, args } = await heldEntry(accepted);
    await unsentChange(entry.id, args);
    await refusedChange(entry.id, args);
    await unsentChange(entry.id, args, (id) => store(id, sx('REJECTED')));
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(accepted);
  });

  it.each(['right away', 'during a later unsent change'])('a release rejection after a refused change counts while the release is unanswered: %s', async (when) => {
    const { entry, args } = await heldEntry(waiting);
    const refused = await refusedChange(entry.id, args);
    if (when === 'right away') {
      const { entryNumber } = await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: refused } });
      vi.spyOn(responses, 'summarizeResponse').mockReturnValue({ ...(sx('REJECTED') as object), keys: { entryNumber } } as never);
      await businessKeyHandler({ id: 'm', environment: 'MOCK', application: 'SX', userDataTag: null, lines: [] });
    } else {
      await unsentChange(entry.id, args, (id) => store(id, sx('REJECTED')));
      await sweepStuckSends(later());
    }
    expect(await entryNow(entry.id)).toMatchObject({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED' });
  });

  it('is still announced when the reply to applying it is lost', async () => {
    const { entry, args } = await heldEntry(waiting);
    const unsent = await unsentChange(entry.id, args);
    await store(unsent, sx('ACCEPTED'));
    const real = prisma.abiDocument.updateMany.bind(prisma.abiDocument);
    vi.spyOn(prisma.abiDocument, 'updateMany').mockImplementationOnce((async (q: never) => {
      await real(q);
      throw new Error('connection lost');
    }) as never);
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
    await sweepStuckSends(later());
    expect(await acceptedNotices(entry.id)).toBe(1);
  });

  it('is applied even if a later refused change got a release answer of its own', async () => {
    const { entry, args } = await heldEntry(waiting);
    const unsent = await unsentChange(entry.id, args);
    await store(unsent, sx('ACCEPTED'));
    const refused = await refusedChange(entry.id, args);
    // Through the real handler: it decides which transmission an untagged release is about.
    const { entryNumber } = await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: refused } });
    vi.spyOn(responses, 'summarizeResponse').mockReturnValue({ ...(sx('REJECTED') as object), keys: { entryNumber } } as never);
    const match = await businessKeyHandler({ id: 'm', environment: 'MOCK', application: 'SX', userDataTag: null, lines: [] });
    await store(match!.transmissionId!, sx('REJECTED'));
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
    expect(await acceptedNotices(entry.id)).toBe(1);
  });

  it('is applied even if a rejection that may be about a refused change came during a later unsent one', async () => {
    const { entry, args } = await heldEntry(waiting);
    await store(await unsentChange(entry.id, args), sx('ACCEPTED'));
    await refusedChange(entry.id, args);
    await unsentChange(entry.id, args, (id) => store(id, sx('REJECTED')));
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject(released);
  });

  it('stays owed an announcement while another change is waiting for CBP', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    const announcing = vi.spyOn(prisma.notification, 'findFirst').mockImplementation((() => dies()) as never);
    void unsentChange(entry.id, args, () => applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') }));
    await until(async () => announcing.mock.calls.length > 0);
    vi.restoreAllMocks();
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    const next = (await entryNow(entry.id)).lastTransmissionId!;
    await sweepStuckSends(later());
    expect(await acceptedNotices(entry.id)).toBe(0);
    await applyEntryVerdict({ docId: entry.id, transmissionId: next, summary: { application: 'AX', verdict: 'REJECTED', conditions: [], keys: {}, narrative: 'NO' } as never });
    await sweepStuckSends(later());
    expect(await acceptedNotices(entry.id)).toBe(1);
  });

  it('keeps CBP\'s reason for refusing a change when the release is accepted', async () => {
    const { entry, args, first } = await heldEntry({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED', lastError: '{"summary":"HOLD"}' });
    await refusedChange(entry.id, args);
    await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
    expect((await entryNow(entry.id)).lastError).toContain('NO');
  });

  it('goes back to looking when a live release wins the race, so it is announced once', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    const unsent = await unsentChange(entry.id, args);
    await store(unsent, sx('ACCEPTED'));
    const real = prisma.cbpInboundMessage.findMany.bind(prisma.cbpInboundMessage);
    vi.spyOn(prisma.cbpInboundMessage, 'findMany').mockImplementationOnce((async (q: never) => {
      await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
      return real(q);
    }) as never);
    await sweepStuckSends(later());
    expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: unsent } })).undoFollowUp).toBe('RECHECK');
  });

  it('is still announced when the server dies right after applying it', async () => {
    const { entry, args } = await heldEntry(waiting);
    const unsent = await unsentChange(entry.id, args);
    await store(unsent, sx('ACCEPTED'));
    const announcing = vi.spyOn(prisma.notification, 'findFirst').mockImplementationOnce((() => dies()) as never);
    void sweepStuckSends(later());
    await until(async () => announcing.mock.calls.length > 0);
    expect((await entryNow(entry.id)).status).toBe('ACCEPTED');
    announcing.mockRestore();
    await sweepStuckSends(later());
    expect(await acceptedNotices(entry.id)).toBe(1);
  });

  it('does not announce an acceptance CBP has cancelled since', async () => {
    const { entry, args } = await heldEntry(waiting);
    const unsent = await unsentChange(entry.id, args);
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' } });
    await prisma.cbpTransmission.update({ where: { id: unsent }, data: { undoFollowUp: 'ACCEPTED' } });
    await sweepStuckSends(later());
    expect(await acceptedNotices(entry.id)).toBe(0);
  });

  it('a late release never revives an entry CBP cancelled', async () => {
    const { entry, first } = await heldEntry(waiting);
    await applyEntryStatusNotice({ docId: entry.id, summary: { notices: [{ code: '23', narrative: 'CANCELLED', date: '122526', time: '0101' }] } as never });
    await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
    expect(await entryNow(entry.id)).toMatchObject({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' });
  });

  it('an acceptance clears the release rejection before it', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    await unsentChange(entry.id, args, async () => {
      await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('REJECTED', 'HOLD') });
      await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('ACCEPTED') });
    });
    expect(await entryNow(entry.id)).toMatchObject({ ...released, lastError: null });
  });

  it('CBP\'s reason outranks our own timeout', async () => {
    const { entry, args, first } = await heldEntry(waiting);
    vi.spyOn(cbpTransport, 'send').mockImplementation(async () => {
      await applyEntryVerdict({ docId: entry.id, transmissionId: first, summary: sx('REJECTED', 'HOLD') });
      throw new Error('timeout');
    });
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    expect((await entryNow(entry.id)).lastError).toContain('HOLD');
  });

  it('does not send an entry whose CBP reason changed while it was being built', async () => {
    const { entry, args } = await heldEntry({ status: 'REJECTED', cargoReleaseStatus: 'REJECTED', lastError: 'A' });
    const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
    vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: never) => {
      await prisma.abiDocument.update({ where: { id: entry.id }, data: { lastError: 'B' } });
      return real(fn);
    }) as never);
    expect((await transmitEntryNative({ ...args, action: 'REPLACE' })).httpStatus).toBe(409);
    expect(await entryNow(entry.id)).toMatchObject({ lastError: 'B', pendingAction: null });
  });

  it('never brings back an entry CBP cancelled after the change was undone', async () => {
    const { entry, args } = await heldEntry(waiting);
    let unsent = '';
    sendThatNeverLeaves(async () => { unsent = (await entryNow(entry.id)).lastTransmissionId!; });
    await transmitEntryNative({ ...args, action: 'REPLACE' });
    await store(unsent, sx('ACCEPTED'));
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' } });
    await sweepStuckSends(later());
    expect(await entryNow(entry.id)).toMatchObject({ status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED' });
  });
});

describe('the database fails around the send', () => {
  const submit = async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    return { isf, run: () => transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' }) };
  };
  /** Refuse the send, and make the next `times` attempts to undo it fail as `how` says. */
  const refuseAndBreakUndo = (times: number, how: 'before' | 'after commit') => {
    const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
    let broken = 0;
    vi.spyOn(cbpTransport, 'send').mockImplementation(async () => {
      vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: never) => {
        if (broken >= times) return real(fn);
        broken++;
        if (how === 'after commit') await real(fn);
        throw new Error('connection lost');
      }) as never);
      throw refusal();
    });
    return () => broken;
  };

  it.each(['before', 'after commit'] as const)('puts the ISF back when one attempt fails %s', async (how) => {
    const { isf, run } = await submit();
    const broken = refuseAndBreakUndo(1, how);
    expect((await run()).httpStatus).toBe(502);
    expect(broken()).toBe(1);
    expect(await isfNow(isf.id)).toMatchObject({ status: 'draft', pendingAction: null });
    expect((await rowsFor(isf.id))[0].status).toBe('FAILED');
  });

  it('puts the ISF back later when the database stays away: we know nothing left', async () => {
    const { isf, run } = await submit();
    refuseAndBreakUndo(3, 'before');
    expect((await run()).httpStatus).toBe(502);
    expect(await isfNow(isf.id)).toMatchObject({ pendingAction: 'ADD' });
    await sweepStuckSends(later());
    expect(await isfNow(isf.id)).toMatchObject({ status: 'draft', pendingAction: null });
    expect((await rowsFor(isf.id))[0].status).toBe('FAILED');
  });

  it('reports a sent ISF as sent even if we cannot write that down, and never sends it again', async () => {
    const { isf, run } = await submit();
    const send = vi.spyOn(cbpTransport, 'send').mockImplementation(async () => {
      vi.spyOn(prisma.cbpTransmission, 'updateMany').mockRejectedValue(new Error('connection lost'));
      return { messageId: 'm1' };
    });
    expect((await run()).httpStatus).toBe(202);
    vi.mocked(prisma.cbpTransmission.updateMany).mockRestore();
    await sweepStuckSends(later());
    expect((await rowsFor(isf.id))[0].status).toBe('UNKNOWN');
    expect((await run()).httpStatus).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a send CBP received is still reported as sent when the history cannot be written', async () => {
    const { org, user } = await makeOrg();
    const isf = await makeIsf(org.id, user.id);
    vi.spyOn(prisma.filingStatusHistory, 'create').mockRejectedValue(new Error('connection lost'));
    expect((await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' })).httpStatus).toBe(202);
  });
});

it('a send we know never left is not called unknown while it cannot be put back yet', async () => {
  const { org, user } = await makeOrg();
  const isf = await makeIsf(org.id, user.id);
  const real = prisma.$transaction.bind(prisma) as (fn: never) => Promise<unknown>;
  vi.spyOn(cbpTransport, 'send').mockRejectedValue(new CbpTransportUnavailableError('down'));
  let first = true;
  vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: never) => {
    if (!first) throw new Error('database went away');
    first = false;
    return real(fn);
  }) as never);
  await transmitIsfNative({ filingId: isf.id, orgId: org.id, userId: user.id, action: 'ADD' });
  await sweepStuckSends(later());
  const { lastTransmissionId } = await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } });
  expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: lastTransmissionId! } })).status).toBe('QUEUED');
  vi.restoreAllMocks();
  await sweepStuckSends(later());
  expect(await prisma.filing.findUniqueOrThrow({ where: { id: isf.id } })).toMatchObject({ status: 'draft', pendingAction: null });
});
