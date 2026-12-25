/** Our staff settle a send nobody knows whether CBP received. */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('../../email.js', async (original) => ({ ...(await original<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { makeAirBill, makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { airAmsHandler } from '../airAmsVerdicts.js';
import { dispatchPending } from '../dispatcher.js';
import * as inboundJob from '../inboundJob.js';
import { AIR_REFUSAL, SN_ACCEPTED } from './lateAnswers.js';
import { resolveSend } from '../resolveSend.js';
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
  return resolveSend({ id, outcome: 'NOT_RECEIVED', ...why, reviewed: false, userId: user.id, ...over });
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
    expect(await settle(row.id, { reviewed: true })).toMatchObject({ ok: false, code: 'CBP_ANSWERED', messages: [{ id: held.id }] });
    expect(await statusOf(row.id)).toBe('UNKNOWN');
  });

  it.each([
    ['an answer nobody could place', {}, { application: 'SN', dispatchedAt: new Date() }],
    ['a garbled message', {}, { dispatchedAt: new Date() }],
    ['a notice about what CBP already had', { action: 'R', isfTransactionNumber: 'ISFNUM0000002' }, { application: 'SA', rawText: 'ISFNUM0000002', matchedEntityType: 'filing', dispatchedAt: new Date() }],
  ])('needs staff to have read %s first', async (_what, tx, message) => {
    const { row } = await unconfirmed(tx);
    const held = await answer(message);
    expect(await settle(row.id)).toMatchObject({ ok: false, code: 'REVIEW_MESSAGES', messages: [{ id: held.id }] });
    expect(await settle(row.id, { reviewed: true })).toMatchObject({ ok: true });
    expect((await audits(row.id))[0].newValue).toMatchObject({ reviewedMessages: [held.id] });
  });

  it('does not mind messages for another send, or from before it', async () => {
    const [{ row }, other] = [await unconfirmed(), await unconfirmed()];
    await answer({ application: 'SN', userDataTag: other.row.userDataTag });
    await answer({ application: 'SN', receivedAt: ago(61) });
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
  it('a refusal of a change marked not received is not credited to the bill CBP holds', async () => {
    const { org: o, user } = await org();
    const bill = await makeAirBill(o.id, user.id);
    const key = `999-12345675-${bill.hawbNumber}`;
    const air = (over: object) => unconfirmed({ entityType: 'air_house_waybill', entityId: bill.id, awbKey: key, ...over });
    const first = (await air({ application: 'FRI', status: 'ACCEPTED', createdAt: ago(200) })).row;
    const change = (await air({
      application: 'FRC',
      priorState: { kind: 'air_house_waybill', status: 'SENT', lastTransmissionId: first.id, aceRecord: true, lastAction: 'FRI', lastErrors: null, wireText: null, sentAt: null },
    })).row;
    await prisma.airHouseWaybill.update({ where: { id: bill.id }, data: { status: 'SENT', lastTransmissionId: change.id, aceRecord: true, lastAction: 'FRC' } });
    expect(await settle(change.id)).toMatchObject({ ok: true });
    const before = await prisma.airHouseWaybill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(before.lastTransmissionId).toBe(first.id);
    const late = await answer({ application: 'FER', rawText: AIR_REFUSAL(key) });
    await dispatchPending({ environment: 'MOCK', handlers: [(r) => airAmsHandler(r)], scope: 'air' });
    expect(await prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ transmissionId: change.id, matchedEntityType: 'cbp_transmission' });
    expect(await prisma.airHouseWaybill.findUniqueOrThrow({ where: { id: bill.id } })).toEqual(before);
    expect(await statusOf(first.id)).toBe('ACCEPTED');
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
