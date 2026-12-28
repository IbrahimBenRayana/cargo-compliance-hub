/** Our staff settle a send nobody knows whether CBP received. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('../../email.js', async (original) => ({ ...(await original<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { makeAirBill, makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { ANSWERED_AFTER_ALL, airAmsHandler } from '../airAmsVerdicts.js';
import { dispatchPending } from '../dispatcher.js';
import * as inboundJob from '../inboundJob.js';
import { AIR_NOTICE, AIR_REFUSAL, SN_ACCEPTED } from './lateAnswers.js';
import { resolveSend } from '../resolveSend.js';
import { reviewUnreadable } from '../reviewMessage.js';
import { loadTransmissionLog } from '../transmissionLog.js';
import { businessKeyHandler, taggedTransmissionHandler } from '../transmissionHandlers.js';
import { flagUnansweredTransmissions } from '../unanswered.js';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const EMPTIED = { pull: { batches: [], received: 0, unreadable: 0, emptied: true, stored: 0, duplicates: 0, acked: 0, missing: 0 }, dispatch: { dispatched: 0, matched: 0, unmatched: 0, failed: 0 } };
const why = { reason: 'CBP client rep found no record of it', checkedWhere: 'ACE Portal and client rep' };

let made: ReturnType<typeof makeOrg> | undefined;
const org = () => (made ??= makeOrg());

beforeEach(async () => {
  vi.restoreAllMocks();
  sendMail.mockReset().mockResolvedValue(true);
  env.CBP_ALERT_CUSTOMERS = 'true';
  vi.spyOn(inboundJob, 'processInbound').mockResolvedValue({ ...EMPTIED, air: EMPTIED } as never);
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = 'TEST_DONE'`;
  await prisma.$executeRaw`UPDATE cbp_transmissions SET alerted_for = 'LATE', status = 'FAILED', last_error = NULL`;
});
afterAll(() => prisma.$disconnect());

/** An ISF whose send ended unknown, an hour ago. */
async function unconfirmed(tx: Record<string, unknown> = {}, record: Record<string, unknown> = {}) {
  const { org: o, user } = await org();
  const isf = await makeIsf(o.id, user.id);
  const id = randomUUID();
  const row = await prisma.cbpTransmission.create({
    data: {
      id, orgId: o.id, environment: 'MOCK', application: 'SF', action: 'A', entityType: 'filing', entityId: isf.id, filerCode: 'S7P',
      userDataTag: `MCL${id.replace(/-/g, '').slice(0, 18)}`, wireText: 'x', status: 'UNKNOWN', createdAt: ago(60), sendStartedAt: ago(60), sendProtocol: 2,
      priorState: { kind: 'filing', status: 'draft', lastTransmissionId: null, submittedAt: null, rejectedAt: null, rejectionReason: null, dropPendingChanges: false },
      ...tx,
    } as never,
  });
  await prisma.filing.update({ where: { id: isf.id }, data: { status: 'submitted', pendingAction: 'ADD', lastTransmissionId: id, ...record } as never });
  return { row, isfId: isf.id, user };
}
const settle = async (id: string, over: object = {}) => {
  const { user } = await org();
  return resolveSend({ id, outcome: 'NOT_RECEIVED', ...why, reviewed: [], userId: user.id, ...over });
};
const answer = (over: object = {}) => prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID(), rawText: 'x', receivedAt: ago(5), ...over } as never });
const statusOf = async (id: string) => (await prisma.cbpTransmission.findUniqueOrThrow({ where: { id } })).status;
const isfNow = (id: string) => prisma.filing.findUniqueOrThrow({ where: { id } });
const audits = (id: string) => prisma.auditLog.findMany({ where: { entityId: id, action: 'cbp.send_resolved' } });
const notices = (id: string) => prisma.notification.findMany({ where: { dedupeKey: { startsWith: `cbp-no-answer:${id}` } } });

describe('CBP does not have it', () => {
  it('puts the record back, says who decided and why, and tells the customer it can be sent again', async () => {
    const { row, isfId, user } = await unconfirmed();
    expect(await settle(row.id)).toEqual({ ok: true, status: 'NOT_RECEIVED' });
    expect(await statusOf(row.id)).toBe('NOT_RECEIVED');
    expect(await isfNow(isfId)).toMatchObject({ status: 'draft', pendingAction: null, lastTransmissionId: null });
    // Without our customer's organization: their own audit page must not show our notes.
    expect(await audits(row.id)).toMatchObject([{ userId: user.id, orgId: null, oldValue: { status: 'UNKNOWN' }, newValue: { status: 'NOT_RECEIVED', orgId: row.orgId, ...why } }]);
    await flagUnansweredTransmissions({ abi: true, air: true });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toMatchObject([{ title: 'CBP did not receive your ISF' }]);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([
    ['it was sent less than 30 minutes ago', { sendStartedAt: ago(29) }, 'TOO_SOON'],
    ['CBP already answered', { status: 'ACCEPTED' }, 'NOT_UNKNOWN'],
    ['it is only unanswered, not unconfirmed', { status: 'SENT' }, 'NOT_UNKNOWN'],
    ['an earlier version sent it, without keeping what to put back', { sendProtocol: null, priorState: undefined }, 'NOT_RESTORABLE'],
  ])('is refused when %s', async (_why, tx, code) => {
    const { row, isfId } = await unconfirmed(tx);
    expect(await settle(row.id)).toMatchObject({ ok: false, code });
    expect((await isfNow(isfId)).pendingAction).toBe('ADD');
    expect(await audits(row.id)).toHaveLength(0);
  });

  it.each([
    ['could not be read', () => Promise.reject(new Error('down'))],
    ['was not read to its end', () => Promise.resolve({ ...EMPTIED, pull: { ...EMPTIED.pull, emptied: false } })],
  ])('is refused when the CBP queue %s', async (_why, run) => {
    vi.mocked(inboundJob.processInbound).mockImplementation(run as never);
    const { row } = await unconfirmed();
    expect(await settle(row.id)).toMatchObject({ ok: false, code: 'QUEUE_NOT_READ' });
    expect(await statusOf(row.id)).toBe('UNKNOWN');
  });

  it.each([
    ['carries its tag', (tag: string) => ({ userDataTag: tag, dispatchedAt: new Date() })],
    ['is not handled yet', () => ({ application: 'SN' })],
    ['names its number', () => ({ rawText: 'SF10 ISFNUM0000001 X', dispatchedAt: new Date(), application: 'SA', matchedEntityType: 'filing' })],
  ])('is refused, whatever staff say, when a CBP message %s', async (_why, message) => {
    const { row } = await unconfirmed({ isfTransactionNumber: 'ISFNUM0000001' });
    const held = await answer(message(row.userDataTag));
    expect(await settle(row.id, { reviewed: [held.id] })).toMatchObject({ ok: false, code: 'CBP_ANSWERED', messages: [{ id: held.id }] });
    expect(await statusOf(row.id)).toBe('UNKNOWN');
  });

  it.each([
    ['an answer nobody could place', {}, { application: 'SN', dispatchedAt: new Date() }],
    ['a notice for an ISF whose number we never learned', {}, { application: 'SA', dispatchedAt: new Date() }],
    ['a garbled message', {}, { dispatchedAt: new Date() }],
    ['a release answer that may be about the version before the change', { application: 'AE', action: 'R', entryNumber: 'S7P12345694' }, { application: 'SX', rawText: 'S7P  12345694', matchedEntityType: 'abi_document', dispatchedAt: new Date() }],
    ['a notice about what CBP already had', { action: 'R', isfTransactionNumber: 'ISFNUM0000002' }, { application: 'SA', rawText: 'ISFNUM0000002', matchedEntityType: 'filing', dispatchedAt: new Date() }],
  ])('needs staff to have read %s first', async (_what, tx, message) => {
    const { row } = await unconfirmed(tx);
    // CBP's notices and untagged answers are linked to the latest send, whether or not they are about it.
    const held = await answer({ ...message, ...('matchedEntityType' in message && { transmissionId: row.id }) });
    expect(await settle(row.id)).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES', messages: [{ id: held.id }] });
    // One that came in while they were reading has to be read too.
    const newer = await answer(message);
    expect(await settle(row.id, { reviewed: [held.id] })).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES' });
    expect(await settle(row.id, { reviewed: [held.id, newer.id] })).toMatchObject({ ok: true });
    expect((await audits(row.id))[0].newValue).toMatchObject({ reviewedMessages: expect.arrayContaining([held.id, newer.id]) });
  });

  // CBP leaves blanks inside an entry number, and one message can carry several entries.
  it.each([['UC', '12345678'], ['SO', '12345686']])('is refused when a %s names the entry as CBP writes it', async (application, number) => {
    const { row } = await unconfirmed({ application: 'AE', entryNumber: `S7P${number}` });
    const held = await answer({ application, rawText: `SO10    S7P  99999999\nSO10    S7P  ${number}`, matchedEntityType: application === 'SO' ? 'abi_document' : null, dispatchedAt: new Date() });
    expect(await settle(row.id)).toMatchObject({ ok: false, code: 'CBP_ANSWERED', messages: [{ id: held.id }] });
  });

  it.each([
    ['accepted', 'CBP_ANSWERED', 'ACCEPTED'],
    ['refused', 'REVIEW_MESSAGES', 'REJECTED'],
  ])('counts an earlier send of the same filing that CBP %s after all', async (_what, code, verdict) => {
    const { row, isfId } = await unconfirmed({ createdAt: ago(300) });
    await settle(row.id);
    const late = await answer({ application: 'SN', userDataTag: row.userDataTag, transmissionId: row.id, matchedEntityType: 'cbp_transmission', parsed: { verdict }, receivedAt: ago(100), dispatchedAt: new Date() });
    const again = await unconfirmed({ entityId: isfId });
    expect(await settle(again.row.id)).toMatchObject({ ok: false, code, messages: [{ id: late.id }] });
  });

  it('has staff read the answers to an earlier send of the same filing that we could not tell apart', async () => {
    const { row, isfId } = await unconfirmed({ createdAt: ago(300) });
    await settle(row.id);
    await prisma.cbpTransmission.update({ where: { id: row.id }, data: { lastError: ANSWERED_AFTER_ALL } });
    const late = await answer({ application: 'SN', userDataTag: row.userDataTag, receivedAt: ago(100), dispatchedAt: new Date() });
    const again = await unconfirmed({ entityId: isfId });
    expect(await settle(again.row.id)).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES', messages: [{ id: late.id }] });
  });

  it('does not mind messages for another send, or from before it', async () => {
    const [{ row }, other] = [await unconfirmed(), await unconfirmed()];
    await answer({ application: 'SN', userDataTag: other.row.userDataTag });
    await answer({ application: 'SN', receivedAt: ago(61) });
    await answer({ application: 'AX', dispatchedAt: new Date() });
    expect(await settle(row.id)).toMatchObject({ ok: true });
  });

  it('changes nothing when the record moved on meanwhile', async () => {
    const { row, isfId } = await unconfirmed();
    await prisma.filing.update({ where: { id: isfId }, data: { pendingAction: null, status: 'cancelled' } });
    expect(await settle(row.id)).toMatchObject({ ok: false, code: 'RECORD_CHANGED' });
    expect(await statusOf(row.id)).toBe('UNKNOWN');
    expect((await isfNow(isfId)).status).toBe('cancelled');
  });

  it('closes one whose record was deleted', async () => {
    const { row, isfId } = await unconfirmed();
    await prisma.filing.delete({ where: { id: isfId } });
    expect(await settle(row.id)).toMatchObject({ ok: true });
  });

  it('changes nothing when it cannot be recorded', async () => {
    const { row, isfId } = await unconfirmed();
    await expect(settle(row.id, { userId: randomUUID() })).rejects.toThrow();
    expect(await statusOf(row.id)).toBe('UNKNOWN');
    expect((await isfNow(isfId)).pendingAction).toBe('ADD');
  });

  it('is decided once when two people press at the same time', async () => {
    const { row } = await unconfirmed();
    const results = await Promise.all([settle(row.id), settle(row.id), settle(row.id, { outcome: 'RECEIVED' })]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await audits(row.id)).toHaveLength(1);
  });
});

it('CBP has it: it waits for the answer again, and a missing answer is reported', async () => {
  const { row, isfId } = await unconfirmed({ alertedFor: 'UNKNOWN' });
  expect(await settle(row.id, { outcome: 'RECEIVED' })).toEqual({ ok: true, status: 'SENT' });
  expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: row.id } })).sentAt).toEqual(row.sendStartedAt);
  expect((await isfNow(isfId)).pendingAction).toBe('ADD');
  expect(await audits(row.id)).toMatchObject([{ newValue: { status: 'SENT', ...why } }]);
  await flagUnansweredTransmissions({ abi: true, air: true });
  expect(await notices(row.id)).toMatchObject([{ title: 'No answer from CBP for your ISF' }]);
});

describe('CBP answers after all', () => {
  const dispatch = () => dispatchPending({ environment: 'MOCK', handlers: [taggedTransmissionHandler, businessKeyHandler], scope: 'abi' });
  const lateMail = () => sendMail.mock.calls.map(([m]) => m.text).join('\n');

  it('alerts staff once, and changes nothing', async () => {
    const { row, isfId } = await unconfirmed();
    await settle(row.id);
    expect((await loadTransmissionLog(row.orgId!, [row.id])).get(row.id)?.problem).toContain('It can be sent again');
    await flagUnansweredTransmissions({ abi: true, air: true });
    const late = await answer({ application: 'SN', userDataTag: row.userDataTag, rawText: SN_ACCEPTED(row.userDataTag) });
    await dispatch();
    expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ transmissionId: row.id, matchedEntityType: 'cbp_transmission' });
    expect(await statusOf(row.id)).toBe('NOT_RECEIVED');
    expect(await isfNow(isfId)).toMatchObject({ status: 'draft', cbpTransactionId: null });
    expect(await flagUnansweredTransmissions({ abi: true, air: true })).toBe(1);
    expect(await flagUnansweredTransmissions({ abi: true, air: true })).toBe(0);
    expect(sendMail).toHaveBeenCalledOnce();
    expect(lateMail()).toContain('double filing');
    expect((await loadTransmissionLog(row.orgId!, [row.id])).get(row.id)?.problem).toContain('Do not send it again');
    expect(await notices(row.id)).toHaveLength(1);
  });

  it('does not tell the customer to send it again because staff reviewed an answer that matches nothing', async () => {
    const { row } = await unconfirmed();
    await settle(row.id);
    const unplaced = await answer({ application: 'SN', receivedAt: new Date(), dispatchedAt: new Date() });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(0);
    await prisma.cbpInboundMessage.update({ where: { id: unplaced.id }, data: { reviewedAt: new Date() } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(0);
  });

  it('does not tell the customer to send it again while an answer may be waiting', async () => {
    const { row } = await unconfirmed();
    await settle(row.id);
    await flagUnansweredTransmissions({ abi: false, air: true });
    expect(await notices(row.id)).toHaveLength(0);
    const waiting = await answer({ application: 'SN', receivedAt: new Date() });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(0);
    // Handled, but nobody can say what it is about.
    await prisma.cbpInboundMessage.update({ where: { id: waiting.id }, data: { dispatchedAt: new Date() } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(0);
    await prisma.cbpInboundMessage.update({ where: { id: waiting.id }, data: { matchedEntityType: 'filing' } });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(1);
  });

  it('counts a message with our tag that we cannot read', async () => {
    const { row } = await unconfirmed();
    await settle(row.id);
    const late = await answer({ application: 'XX', userDataTag: row.userDataTag });
    await dispatch();
    expect((await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: late.id } })).matchedEntityType).toBe('cbp_transmission');
  });

  it('does not tell the customer to send it again while staff cannot be reached about the answer', async () => {
    const { row } = await unconfirmed();
    await settle(row.id);
    await answer({ application: 'SN', userDataTag: row.userDataTag });
    await dispatch();
    sendMail.mockResolvedValue(false);
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(0);
  });

  it('does not tell the customer to send it again when the answer came first', async () => {
    const { row } = await unconfirmed();
    await settle(row.id);
    await answer({ application: 'SN', userDataTag: row.userDataTag, rawText: SN_ACCEPTED(row.userDataTag) });
    await dispatch();
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(await notices(row.id)).toHaveLength(0);
    expect(lateMail()).toContain(row.id);
  });
});

describe('air waybills', () => {
  const PRIOR = { kind: 'air_house_waybill', status: 'DRAFT', lastTransmissionId: null, aceRecord: false, lastAction: null, lastErrors: null, wireText: null, sentAt: null };
  const dispatch = () => dispatchPending({ environment: 'MOCK', handlers: [(r) => airAmsHandler(r)], scope: 'air' });
  const billNow = (id: string) => prisma.airHouseWaybill.findUniqueOrThrow({ where: { id } });
  async function waybill() {
    const { org: o, user } = await org();
    const bill = await makeAirBill(o.id, user.id);
    const key = `999-12345675-${bill.hawbNumber}`;
    const send = async (over: object, record: object = {}) => {
      const { row } = await unconfirmed({ entityType: 'air_house_waybill', entityId: bill.id, awbKey: key, application: 'FRI', priorState: PRIOR, ...over });
      await prisma.airHouseWaybill.update({ where: { id: bill.id }, data: { status: 'SENT', lastTransmissionId: row.id, aceRecord: true, lastAction: 'FRI', ...record } });
      return row;
    };
    return { bill, key, send };
  }

  it('a refusal of a change marked not received is not credited to the bill CBP holds', async () => {
    const { bill, key, send } = await waybill();
    const first = await send({ status: 'ACCEPTED', createdAt: ago(200) });
    const change = await send({ application: 'FRC', priorState: { ...PRIOR, status: 'SENT', lastTransmissionId: first.id, aceRecord: true, lastAction: 'FRI' } }, { lastAction: 'FRC' });
    expect(await settle(change.id)).toMatchObject({ ok: true });
    const before = await billNow(bill.id);
    expect(before.lastTransmissionId).toBe(first.id);
    const late = await answer({ application: 'FER', rawText: AIR_REFUSAL(key) });
    await dispatch();
    expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ transmissionId: change.id, matchedEntityType: 'cbp_transmission' });
    expect(await billNow(bill.id)).toEqual(before);
    expect(await statusOf(first.id)).toBe('ACCEPTED');
    // A notice is about the version CBP does hold, and still reaches the waybill.
    const notice = await answer({ application: 'FSN', rawText: AIR_NOTICE(key) });
    await dispatch();
    expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: notice.id } })).toMatchObject({ transmissionId: first.id, matchedEntityType: 'air_house_waybill' });
  });

  it('a CBP notice is about the filing we took for not received, not an older one CBP refused', async () => {
    const { bill, key, send } = await waybill();
    await send({ status: 'REJECTED', createdAt: ago(200) });
    const second = await send({});
    expect(await settle(second.id)).toMatchObject({ ok: true });
    await send({ application: 'FSQ', status: 'SENT', createdAt: ago(1) }, { status: 'DRAFT', lastTransmissionId: null, aceRecord: false, lastAction: null });
    const before = await billNow(bill.id);
    const late = await answer({ application: 'FSN', rawText: AIR_NOTICE(key) });
    await dispatch();
    expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ transmissionId: second.id, matchedEntityType: 'cbp_transmission' });
    expect(await billNow(bill.id)).toEqual(before);
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(sendMail.mock.calls.map(([m]) => m.text).join()).toContain(second.id);
    expect(await notices(second.id)).toHaveLength(0);
  });

  it('a refusal that may be of the earlier send alerts staff, as well as refusing the later one', async () => {
    const { key, send } = await waybill();
    const first = await send({ createdAt: ago(200), sendStartedAt: ago(200) });
    expect(await settle(first.id)).toMatchObject({ ok: true });
    const again = await send({ status: 'SENT', sentAt: ago(10), createdAt: ago(10) });
    await answer({ application: 'FER', rawText: AIR_REFUSAL(key) });
    await dispatch();
    expect(await statusOf(again.id)).toBe('REJECTED');
    expect(await statusOf(first.id)).toBe('NOT_RECEIVED');
    await flagUnansweredTransmissions({ abi: true, air: true });
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail.mock.calls[0][0].text).toContain(first.id);
  });

  it('the same for two changes, without blaming the filing before them', async () => {
    const { key, send } = await waybill();
    const filed = await send({ createdAt: ago(300), sendStartedAt: ago(300) });
    expect(await settle(filed.id)).toMatchObject({ ok: true });
    await send({ status: 'ACCEPTED', createdAt: ago(250) });
    const change = await send({ application: 'FRC', createdAt: ago(200), sendStartedAt: ago(200) });
    expect(await settle(change.id)).toMatchObject({ ok: true });
    await send({ application: 'FRC', status: 'SENT', sentAt: ago(10), createdAt: ago(10) }, { lastAction: 'FRC' });
    await answer({ application: 'FER', rawText: AIR_REFUSAL(key) });
    await dispatch();
    await flagUnansweredTransmissions({ abi: true, air: true });
    const mail = sendMail.mock.calls.map(([m]) => m.text).join();
    expect(mail).toContain(change.id);
    expect(mail).not.toContain(filed.id);
  });

  it('a hold still reaches the waybill after a status query was marked not received', async () => {
    const { bill, key, send } = await waybill();
    const filed = await send({ status: 'ACCEPTED', createdAt: ago(200) });
    const { row: query } = await unconfirmed({ entityType: 'air_house_waybill', entityId: bill.id, awbKey: key, application: 'FSQ', priorState: undefined });
    expect(await settle(query.id)).toMatchObject({ ok: true });
    const hold = await answer({ application: 'FSN', rawText: AIR_NOTICE(key) });
    await dispatch();
    expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: hold.id } })).toMatchObject({ transmissionId: filed.id, matchedEntityType: 'air_house_waybill' });
  });

  it('a late "on file" answer to a query flags the filing too, and "not on file" does not block it', async () => {
    const { bill, key, send } = await waybill();
    const query = () => unconfirmed({ entityType: 'air_house_waybill', entityId: bill.id, awbKey: key, application: 'FSQ', priorState: undefined });
    const fsc = async (code: string) => {
      await answer({ application: 'FSC', rawText: ['FSC', 'JFKXYZ', key, 'ARR/XYZ123/25OCT', `FSC/${code}`, ...(code === '10' ? ['WBL/NRT/T10/K2.125/WIDGETS'] : [])].join('\r\n') });
      await dispatch();
    };
    const filed = await send({ createdAt: ago(70), sendStartedAt: ago(70) });
    await settle((await query()).row.id);
    await fsc('00');
    expect(await settle(filed.id)).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES' });
    const read = (await prisma.cbpInboundMessage.findMany({ where: { rawText: { contains: key } } })).map((m) => m.id);
    expect(await settle(filed.id, { reviewed: read })).toMatchObject({ ok: true });
    const problem = async () => (await loadTransmissionLog(filed.orgId!, [filed.id])).get(filed.id)?.problem;
    await fsc('00');
    expect(await problem()).toContain('It can be sent again');
    await fsc('10');
    await flagUnansweredTransmissions({ abi: true, air: true });
    expect(sendMail.mock.calls.map(([m]) => m.text).join()).toContain(filed.id);
    expect(await notices(filed.id)).toHaveLength(0);
    expect(await problem()).toContain('Do not send it again');
  });

  it('an earlier send that CBP refused after all does not block the next for good', async () => {
    const { key, send } = await waybill();
    const first = await send({ createdAt: ago(300), sendStartedAt: ago(300) });
    expect(await settle(first.id)).toMatchObject({ ok: true });
    const late = await answer({ application: 'FER', rawText: AIR_REFUSAL(key), receivedAt: ago(200) });
    await dispatch();
    const again = await send({});
    expect(await settle(again.id)).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES', messages: [{ id: late.id }] });
  });

  it('a message for another house whose number starts the same does not count', async () => {
    const { key, send } = await waybill();
    const row = await send({});
    await answer({ application: 'FSN', rawText: AIR_NOTICE(`${key}0`), matchedEntityType: 'air_house_waybill', dispatchedAt: new Date() });
    expect(await settle(row.id)).toMatchObject({ ok: true });
  });

  it.each([
    ['is refused when a notice names the waybill', 'FSN', (key: string) => AIR_NOTICE(key), 'CBP_ANSWERED'],
    ['is refused when a notice names a part of the waybill', 'FSN', (key: string) => AIR_NOTICE(`${key}-A`), 'CBP_ANSWERED'],
    ['needs staff to read an answer that CBP has no such waybill', 'FSC', (key: string) => ['FSC', 'JFKXYZ', key, 'FSC/00'].join('\r\n'), 'REVIEW_MESSAGES'],
  ])('%s', async (_what, application, text, code) => {
    const { key, send } = await waybill();
    const row = await send({});
    await answer({ application, rawText: text(key), matchedEntityType: 'air_house_waybill', dispatchedAt: new Date() });
    expect(await settle(row.id)).toMatchObject({ ok: false, code });
  });
});

it('an entry goes back through the same undo', async () => {
  const { org: o, user, filerCode } = await org();
  const entry = await makeEntry(o.id, user.id, filerCode);
  const { row } = await unconfirmed({
    application: 'AE', entityType: 'abi_document', entityId: entry.id,
    priorState: { kind: 'abi_document', status: 'DRAFT', lastTransmissionId: null, heldTransmissionId: null, entrySummaryStatus: null, cargoReleaseStatus: null, releaseAnswerId: null, releaseRequested: false, lastError: null },
  });
  await prisma.abiDocument.update({ where: { id: entry.id }, data: { status: 'SENT', pendingAction: 'ADD', lastTransmissionId: row.id } });
  expect(await settle(row.id)).toMatchObject({ ok: true });
  expect(await prisma.abiDocument.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ status: 'DRAFT', pendingAction: null, lastTransmissionId: null });
});

it('one CBP message that could not be read has to be looked at, with what was found, also after it was settled', async () => {
  const { row, user } = await unconfirmed({ environment: 'CERT' }); // it cannot be deleted: not in the way of the others
  const bad = await prisma.cbpUnreadableMessage.create({ data: { environment: 'CERT', mqMessageId: randomUUID(), reasonCode: 2119, raw: Buffer.from('ISF ACC\u00c9PTED', 'latin1') } });
  await reviewUnreadable({ id: bad.id, reason: 'This is the acceptance of an ISF', userId: user.id });
  const refusal = await settle(row.id);
  expect(refusal).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES', messages: [{ id: bad.id, text: expect.stringMatching(/This is the acceptance of an ISF[^]*ISF ACC\u00c9PTED/) }] });
  expect(await settle(row.id, { reviewed: [bad.id] })).toEqual({ ok: true, status: 'NOT_RECEIVED' });
});
