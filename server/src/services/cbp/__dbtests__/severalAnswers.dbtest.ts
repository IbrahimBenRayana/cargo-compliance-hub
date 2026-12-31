/** One CBP message with answers to several filings, from the stored message to the filings. */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { prisma } from '../../../config/database.js';
import { makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { OUTPUT_E0, OUTPUT_E1 } from '../../../abi-engine/ae/responseDefs.js';
import { SF10, SF90 } from '../../../abi-engine/isf/recordDefs.js';
import { WP10, WT95 } from '../../../abi-engine/inbond/recordDefs.js';
import { transmitEntryNative } from '../nativeEntry.js';
import { dispatchPending } from '../dispatcher.js';
import { envelopeKeys } from '../inbound.js';
import { flagUnansweredTransmissions } from '../unanswered.js';
import { businessKeyHandler, taggedTransmissionHandler } from '../transmissionHandlers.js';

beforeEach(() => prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now() WHERE dispatched_at IS NULL`);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());

const org = makeOrg();
async function sentEntry() {
  const { org: o, user, filerCode } = await org;
  const entry = await makeEntry(o.id, user.id, filerCode);
  await transmitEntryNative({ docId: entry.id, orgId: o.id, userId: user.id, acknowledgeWarnings: true, action: 'ADD' });
  const { lastTransmissionId } = await entryNow(entry.id);
  return { id: entry.id, tx: await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: lastTransmissionId! } }) };
}
const entryNow = (id: string) => prisma.abiDocument.findUniqueOrThrow({ where: { id } });
const answer = (number: string, ok: boolean) => [
  writeRecord(OUTPUT_E0, { referenceDataTypeCode: 'SUMMRY', occurrencePosition: '1', refIdConstant: 'REF ID:', referenceDataText: `${number.slice(0, 3)} ${number.slice(3)} REF001       001` }),
  writeRecord(OUTPUT_E1, ok ? { dispositionTypeCode: 'A', severityCode: ' ', conditionCode: 'S01', narrativeText: 'SUMMARY HAS BEEN ADDED' } : { dispositionTypeCode: 'R', severityCode: 'F', conditionCode: 'R01', narrativeText: 'TRANSACTION DATA REJECTED' })];
async function arrives(appId: string, ...blocks: Array<{ userData?: string; transactionLines: string[] }>) {
  const lines = buildBatch({ sender: { siteCode: '1303', idCode: 'S7P', password: 'X' }, appId, blocks: blocks.map((b) => ({ port: '1303', filerCode: 'S7P', ...b })) });
  return prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText: lines.join('\n'), ...envelopeKeys(lines) } });
}
const run = () => dispatchPending({ environment: 'MOCK', scope: 'abi', handlers: [taggedTransmissionHandler, businessKeyHandler] });
const partsOf = (m: { mqMessageId: string }) => prisma.cbpInboundMessage.findMany({ where: { mqMessageId: m.mqMessageId, part: { gt: 0 } }, orderBy: { part: 'asc' } });
const block = (e: Awaited<ReturnType<typeof sentEntry>>, ok: boolean) => ({ userData: e.tx.userDataTag, transactionLines: answer(e.tx.entryNumber!, ok) });

it('updates every entry it answers, once', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', block(a, true), block(b, false));
  expect(await run()).toMatchObject({ matched: 2, failed: 0 });
  const both = [await entryNow(a.id), await entryNow(b.id)];
  expect(both).toMatchObject([{ entrySummaryStatus: 'ACCEPTED' }, { entrySummaryStatus: 'REJECTED' }]);
  expect(await partsOf(whole)).toMatchObject([{ transmissionId: a.tx.id, matchedEntityId: a.id }, { transmissionId: b.tx.id, matchedEntityId: b.id }]);
  expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: whole.id } })).toMatchObject({ rawText: whole.rawText, transmissionId: null, matchedEntityId: whole.id, dispatchedAt: expect.any(Date) });

  await run();
  expect(await partsOf(whole)).toHaveLength(2);
  // Each answer is in the history of its own entry, once.
  for (const [entry, verdict] of [[a, 'ACCEPTED'], [b, 'REJECTED']] as const) {
    expect(await prisma.auditLog.findMany({ where: { entityId: entry.id, action: 'cbp.answered' } }))
      .toMatchObject([{ orgId: (await org).org.id, userId: null, via: 'SYSTEM', newValue: { application: 'AX', verdict, transmissionId: entry.tx.id } }]);
  }
  expect([await entryNow(a.id), await entryNow(b.id)]).toEqual(both);
});

it('one answer that fails does not hold back the other, and is tried again alone', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', block(a, true), block(b, true));
  const tried: string[] = [];
  await dispatchPending({ environment: 'MOCK', scope: 'abi', handlers: [async (row) => { tried.push(row.userDataTag!); if (row.userDataTag === a.tx.userDataTag) throw new Error('blip'); return taggedTransmissionHandler(row); }] });
  expect(tried).toEqual([a.tx.userDataTag, b.tx.userDataTag]);
  expect((await entryNow(b.id)).entrySummaryStatus).toBe('ACCEPTED');
  const [first, second] = await partsOf(whole);
  expect([first.dispatchedAt, second.dispatchedAt]).toEqual([null, expect.any(Date)]);
  // As received: an answer never counts as newer than the next message.
  expect([first.receivedAt, second.receivedAt]).toEqual([whole.receivedAt, whole.receivedAt]);
  await run();
  expect((await entryNow(a.id)).entrySummaryStatus).toBe('ACCEPTED');
});

it('answers left for a later run are handled in the order CBP gave them', async () => {
  const whole = await arrives('AX', ...Array.from({ length: 12 }, (_, i) => ({ transactionLines: answer(`S7P${10000000 + i}`, true) })));
  const seen: number[] = [];
  const handlers = [async (row: { id: string }) => { seen.push((await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: row.id } })).part); throw new Error('blip'); }];
  await dispatchPending({ environment: 'MOCK', scope: 'abi', handlers });
  await dispatchPending({ environment: 'MOCK', scope: 'abi', handlers });
  const order = Array.from({ length: 12 }, (_, i) => i + 1);
  expect(seen).toEqual([...order, ...order]);
  await prisma.cbpInboundMessage.updateMany({ where: { mqMessageId: whole.mqMessageId }, data: { dispatchedAt: new Date() } });
});

it('a crash while it is cut leaves it whole, and it is cut in the next run', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', block(a, true), block(b, true));
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_no_part() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'the server died'; END; $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe('CREATE TRIGGER test_no_part BEFORE INSERT ON cbp_inbound_messages FOR EACH ROW WHEN (NEW.part = 2) EXECUTE FUNCTION test_no_part()');
  try {
    expect(await run()).toMatchObject({ failed: 1, matched: 0 });
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_no_part ON cbp_inbound_messages');
  }
  expect(await partsOf(whole)).toHaveLength(0);
  expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: whole.id } })).toMatchObject({ dispatchedAt: null, failingSince: expect.any(Date) });
  expect(await run()).toMatchObject({ failed: 0, matched: 2 });
  expect(await partsOf(whole)).toMatchObject([{ triedAt: null }, { triedAt: null }]);
});

it('two servers cut it once', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', block(a, true), block(b, true));
  const runs = await Promise.all([run(), run(), run()]);
  expect(runs.map((r) => r.failed)).toEqual([0, 0, 0]);
  expect((await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: whole.id } })).parseError).toBeNull();
  await run();
  expect(await partsOf(whole)).toHaveLength(2);
  expect([(await entryNow(a.id)).entrySummaryStatus, (await entryNow(b.id)).entrySummaryStatus]).toEqual(['ACCEPTED', 'ACCEPTED']);
});

it('an answer about another entry under our tag is not ours', async () => {
  const e = await sentEntry();
  const whole = await arrives('AX', { userData: e.tx.userDataTag, transactionLines: [...answer('S7P99999999', false), ...answer(e.tx.entryNumber!, true)] });
  await run();
  expect((await entryNow(e.id)).entrySummaryStatus).toBe('ACCEPTED');
  expect(await partsOf(whole)).toMatchObject([{ matchedEntityId: null, dispatchedAt: expect.any(Date) }, { matchedEntityId: e.id }]);
});

it.each([
  ['a send that waits', { status: 'SENT', sentAt: new Date() }, { status: 'SENT' }],
  ['one we took for not sent: CBP has it', { status: 'FAILED', lastError: 'x', createdAt: new Date(Date.now() - 30 * 60_000) }, { status: 'SENT', lastError: null, staffAlertedFor: 'ANSWER' }],
  ['one staff marked as not received: they hear of it', { status: 'NOT_RECEIVED' }, { status: 'NOT_RECEIVED', alertedFor: 'LATE' }],
])('an ISF send never takes an answer when it cannot tell which one is its own (%s)', async (_name, before, after) => {
  const { org: o, user } = await org;
  const isf = await makeIsf(o.id, user.id);
  const tag = `MCL${randomUUID().replaceAll('-', '').slice(0, 17).toUpperCase()}`;
  const tx = await prisma.cbpTransmission.create({ data: { orgId: o.id, environment: 'MOCK', application: 'SF', action: 'A', entityType: 'filing', entityId: isf.id, filerCode: 'S7P', userDataTag: tag, wireText: 'A', ...before } });
  const sn = (n: string, ok: boolean) => [
    writeRecord(SF10, { isfSubmissionType: '1', shipmentTypeCode: '01', actionCode: 'A', isfImporterNumberQualifier: 'EI', isfImporterNumber: '56-123456789', isfTransactionNumber: n }),
    writeRecord(SF90, { messageTypeCode: ok ? '02' : '01', narrativeMessageText: 'X' })];
  await arrives('SN', { userData: tag, transactionLines: [...sn('S7P-1', true), ...sn('S7P-2', false)] });
  expect(await run()).toMatchObject({ unmatched: 2 });
  await flagUnansweredTransmissions({ abi: true, air: true });
  expect(await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: tx.id } })).toMatchObject({ respondedAt: null, ...after });
  expect(await prisma.notification.count({ where: { filingId: isf.id } })).toBe(0);
});

it('an answer that names another entry never changes ours, though it came alone under our tag', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', { userData: a.tx.userDataTag, transactionLines: answer('S7P99999999', false) }, block(b, true));
  await run();
  expect(await entryNow(a.id)).toMatchObject({ status: 'SENT', entrySummaryStatus: null });
  expect((await entryNow(b.id)).entrySummaryStatus).toBe('ACCEPTED');
  expect((await partsOf(whole))[0]).toMatchObject({ matchedEntityId: null, dispatchedAt: expect.any(Date) });
});

it('an entry number in other columns than we read is still ours', async () => {
  const e = await sentEntry();
  const [name, verdict] = answer(e.tx.entryNumber!, true);
  await arrives('AX', { userData: e.tx.userDataTag, transactionLines: [name.slice(0, 24) + name.slice(25), verdict] });
  await run();
  expect((await entryNow(e.id)).entrySummaryStatus).toBe('ACCEPTED');
});

it('an in-bond event is answered under the number it went out with', async () => {
  const { org: o } = await org;
  const tag = `MCL${randomUUID().replaceAll('-', '').slice(0, 17).toUpperCase()}`;
  const event = writeRecord(WP10, { actionCode: '1', inBondNumber: 'V12345678901' });
  const tx = await prisma.cbpTransmission.create({ data: { orgId: o.id, environment: 'MOCK', application: 'WP', entityType: 'inbond_event', entityId: randomUUID(), filerCode: 'S7P', userDataTag: tag, wireText: event, inbondNumber: '123456782', status: 'SENT', sentAt: new Date() } });
  await arrives('WT', { userData: tag, transactionLines: [event, writeRecord(WT95, { narrativeMessageTypeCode: '02', narrativeMessageId: '001', narrativeMessage: 'X' })] });
  await run();
  expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: tx.id } })).status).toBe('ACCEPTED');
});

it('staff hear of a send that failed for whoever sent it, and that CBP accepted', async () => {
  const e = await sentEntry();
  await prisma.cbpTransmission.update({ where: { id: e.tx.id }, data: { status: 'FAILED', lastError: 'mq-bridge unreachable', sentAt: null } });
  await arrives('AX', block(e, true));
  await run();
  await flagUnansweredTransmissions({ abi: true, air: true });
  expect(await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: e.tx.id } })).toMatchObject({ status: 'ACCEPTED', alertedFor: 'LATE' });
});

it('CBP naming an entry twice is one answer', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const [name, verdict] = answer(a.tx.entryNumber!, true);
  await arrives('AX', { userData: a.tx.userDataTag, transactionLines: [name, name, verdict] }, block(b, true));
  await run();
  expect((await entryNow(a.id)).entrySummaryStatus).toBe('ACCEPTED');
});

it('a message already linked to a send is not shown next to its answers', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', block(a, true), block(b, true));
  await prisma.cbpInboundMessage.update({ where: { id: whole.id }, data: { transmissionId: a.tx.id, parsed: { application: 'AX' } } });
  await run();
  expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: whole.id } })).toMatchObject({ transmissionId: null, parsed: null });
  expect(await prisma.cbpInboundMessage.count({ where: { transmissionId: a.tx.id } })).toBe(1);
});

it('a send whose tag came back with only other filings still gets reported as unanswered', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  await arrives('AX', { userData: a.tx.userDataTag, transactionLines: [...answer('S7P99999999', true), ...answer('S7P88888888', true)] }, block(b, true));
  await run();
  const ago = new Date(Date.now() - 30 * 60_000);
  await prisma.$executeRaw`UPDATE cbp_transmissions SET sent_at = ${ago} WHERE id = ${a.tx.id}::uuid`;
  await flagUnansweredTransmissions({ abi: true, air: true });
  expect(await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: a.tx.id } })).toMatchObject({ status: 'SENT', alertedFor: 'ANSWER' });
});

it('a part, too, never changes once received', async () => {
  const [a, b] = [await sentEntry(), await sentEntry()];
  const whole = await arrives('AX', block(a, true), block(b, true));
  await run();
  const [part] = await partsOf(whole);
  await expect(prisma.cbpInboundMessage.update({ where: { id: part.id }, data: { part: 7 } })).rejects.toThrow();
  await expect(prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: whole.mqMessageId, rawText: 'x' } })).rejects.toMatchObject({ code: 'P2002' });
});
