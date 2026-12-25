/** Who is told when CBP has not answered, or when a send was interrupted. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

const sendMail = vi.hoisted(() => vi.fn(async (_mail: { to: string; subject: string; text: string; html: string }) => true));
vi.mock('../../email.js', async (real) => ({ ...(await real<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { makeAirBill, makeEntry, makeIsf, makeOrg } from '../../../__dbtests__/fixtures.js';
import { airEnvelopeKeys } from '../airAmsVerdicts.js';
import { flagUnansweredTransmissions } from '../unanswered.js';
import { SEND_INTERRUPTED } from '../stuckSends.js';
import { loadTransmissionLog } from '../transmissionLog.js';

const now = new Date();
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const check = (read = { abi: true, air: true }) => flagUnansweredTransmissions(read, now);

beforeEach(async () => {
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = 'TEST_DONE'`;
  sendMail.mockReset().mockResolvedValue(true);
  env.CBP_ALERT_CUSTOMERS = 'true';
  // Nothing left over from another test may be reported in this one.
  await prisma.$executeRawUnsafe(`UPDATE cbp_transmissions SET alerted_for = 'TEST_DONE', status = 'FAILED', last_error = NULL`);
  await prisma.abiDocument.updateMany({ data: { releaseRequested: false } });
});
afterAll(() => prisma.$disconnect());

/** One org for all: a test that needs its own notices looks them up by record. */
let made: ReturnType<typeof makeOrg> | undefined;
const org = () => (made ??= makeOrg());

async function sent(over: Record<string, unknown> = {}) {
  const { org: o } = await org();
  const tag = randomUUID().replaceAll('-', '').slice(0, 20);
  return prisma.cbpTransmission.create({
    data: {
      orgId: o.id, environment: 'MOCK', application: 'SF', action: 'A', entityType: 'filing', entityId: randomUUID(), filerCode: 'S7P', userDataTag: tag,
      wireText: 'A', status: 'SENT', sentAt: ago(30), createdAt: ago(30), sendProtocol: 2, sendStartedAt: ago(30), ...over,
    } as never,
  });
}
const isfSent = async (over: Record<string, unknown> = {}) => {
  const { org: o, user } = await org();
  const isf = await makeIsf(o.id, user.id);
  return sent({ entityId: isf.id, ...over });
};
const noticesOf = (id: string) => prisma.notification.findMany({ where: { dedupeKey: { startsWith: 'cbp-no-answer:', contains: id } }, include: { deliveries: true } });
const staffMail = () => sendMail.mock.calls.map(([mail]) => mail.text).join('\n');

it('tells the customer and staff once when CBP has not answered in 20 minutes', async () => {
  const tx = await isfSent();
  const fresh = await isfSent({ sentAt: ago(19) });
  await check();
  await check();
  const [notice, ...more] = await noticesOf(tx.id);
  expect(more).toHaveLength(0);
  expect(notice).toMatchObject({ type: 'cbp_no_answer', filingId: tx.entityId, linkUrl: `/shipments/${tx.entityId}`, title: 'No answer from CBP for your ISF' });
  expect(notice.deliveries).toHaveLength(1);
  expect(sendMail).toHaveBeenCalledOnce();
  expect(staffMail()).toContain(tx.id);
  expect(staffMail()).not.toContain(fresh.id);
  expect(await noticesOf(fresh.id)).toHaveLength(0);
});

it('says at once that a delivery is not confirmed, and again if it left after all and stays unanswered', async () => {
  const tx = await isfSent({ status: 'UNKNOWN', sentAt: null, createdAt: ago(3) });
  await check();
  const [notice] = await noticesOf(tx.id);
  expect(notice.title).toBe('Delivery to CBP not confirmed for your ISF');
  expect(notice.message).toContain('Do not send it again');
  await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status: 'SENT', sentAt: ago(25) } });
  await check();
  expect(await noticesOf(tx.id)).toHaveLength(2);
  expect(sendMail).toHaveBeenCalledTimes(2);
});

it('reaches every row, however many are waiting', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 205; i++) ids.push((await sent({ entityType: 'air_house_waybill', application: 'FSQ', sentAt: ago(500 - i) })).id);
  await check();
  expect(await prisma.cbpTransmission.count({ where: { id: { in: ids }, alertedFor: 'ANSWER' } })).toBe(205);
});

describe('CBP answered without saying yes or no', () => {
  it.each([
    ['at once', {}],
    ['when the send itself was never confirmed', { sentAt: null }],
    ['when everybody was told before that CBP was silent', { alertedFor: 'ANSWER', staffAlertedFor: 'ANSWER' }],
  ])('staff are told once, and the customer nothing: %s', async (_when, over) => {
    const tx = await isfSent({ status: 'CONDITIONAL', respondedAt: ago(1), ...over });
    await check();
    await check();
    expect(sendMail).toHaveBeenCalledOnce();
    expect(staffMail()).toContain(tx.id);
    expect(staffMail()).toContain('neither yes nor no');
    expect(await noticesOf(tx.id)).toHaveLength(0);
  });

  it('the customer does not hear of silence when that answer lands while staff are being told', async () => {
    const tx = await isfSent();
    sendMail.mockImplementationOnce(async () => { await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status: 'CONDITIONAL' } }); return true; });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0);
  });

  it('is not about sends from before, nor about air warnings', async () => {
    await isfSent({ status: 'CONDITIONAL', sendProtocol: null });
    await sent({ entityType: 'air_house_waybill', application: 'FRI', status: 'CONDITIONAL' });
    await check();
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('CBP answered the release of an entry, but not its summary', () => {
  async function released(over: Record<string, unknown> = {}, doc: Record<string, unknown> = {}, answer: Record<string, unknown> = {}) {
    const { org: o, user, filerCode } = await org();
    const entry = await makeEntry(o.id, user.id, filerCode);
    const tx = await sent({ entityType: 'abi_document', entityId: entry.id, application: 'AE', ...over });
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { status: 'SENT', pendingAction: 'ADD', lastTransmissionId: tx.id, ...doc } as never });
    await prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', application: 'SX', mqMessageId: randomUUID(), rawText: 'x', userDataTag: tx.userDataTag, transmissionId: tx.id, matchedEntityType: 'abi_document', matchedEntityId: entry.id, dispatchedAt: now, parsed: { application: 'SX', verdict: 'ACCEPTED', conditions: [], keys: {} }, ...answer } as never });
    return { tx, orgId: o.id };
  }

  it.each([['with our tag', {}], ['without it', { userDataTag: null }]])('says exactly that (%s)', async (_name, answer) => {
    const { tx, orgId } = await released({}, {}, answer);
    await check();
    const [notice] = await noticesOf(tx.id);
    expect(notice.title).toBe('No answer from CBP for your entry summary');
    expect(notice.message).toContain('answered the cargo release');
    expect(notice.message).not.toContain('client representative');
    expect((await loadTransmissionLog(orgId, [tx.id])).get(tx.id)).toMatchObject({ overdue: true, problem: expect.stringContaining('not the entry summary') });
  });

  it('does not say so of a release answer that is about another entry', async () => {
    const { tx, orgId } = await released({}, {}, { transmissionId: null, matchedEntityType: null, matchedEntityId: null });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0); // our tag came back, so CBP is not silent
    expect(staffMail()).toContain('we hold a CBP message');
    expect((await loadTransmissionLog(orgId, [tx.id])).get(tx.id)?.problem).not.toContain('answered the cargo release');
  });

  it('warns staff of a double filing when we had called it not sent', async () => {
    const { tx } = await released({ alertedFor: 'NOT_SENT' });
    await check();
    expect(staffMail()).toContain(tx.id);
    expect(staffMail()).toContain('double filing');
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('is no news to the customer once CBP cancelled the entry', async () => {
    const { tx, orgId } = await released({}, { status: 'CANCELLED', cargoReleaseStatus: 'CANCELLED', pendingAction: null });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0);
    expect((await loadTransmissionLog(orgId, [tx.id])).get(tx.id)).toMatchObject({ overdue: false, problem: null });
  });
});

describe('something goes wrong while telling people', () => {
  it('emails staff again when the email failed, without telling the customer twice', async () => {
    const tx = await isfSent();
    sendMail.mockResolvedValueOnce(false);
    await check();
    expect((await noticesOf(tx.id))[0].message, 'not true yet').not.toContain('support has been alerted');
    await check();
    await check();
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('tells the customer again when that failed, and the others meanwhile', async () => {
    const [broken, fine] = [await isfSent(), await isfSent()];
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_refuse_delivery() RETURNS trigger AS $$ BEGIN IF EXISTS (SELECT 1 FROM notifications n WHERE n.id = NEW.notification_id AND n.dedupe_key LIKE '%${broken.id}%') THEN RAISE EXCEPTION 'database went away'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER test_refuse_delivery BEFORE INSERT ON notification_deliveries FOR EACH ROW EXECUTE FUNCTION test_refuse_delivery()');
    try {
      await check();
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER test_refuse_delivery ON notification_deliveries');
    }
    expect(await noticesOf(broken.id)).toHaveLength(0);
    expect(await noticesOf(fine.id)).toHaveLength(1);
    expect(staffMail()).toContain(broken.id);
    await check();
    expect((await noticesOf(broken.id))[0].deliveries).toHaveLength(1);
    expect(sendMail, 'staff already knew').toHaveBeenCalledOnce();
  });
});

describe('an entry whose cargo release CBP has not answered', () => {
  async function accepted(doc: Record<string, unknown> = {}, tx: Record<string, unknown> = {}) {
    const { org: o, user, filerCode } = await org();
    const entry = await makeEntry(o.id, user.id, filerCode);
    const ae = await sent({ entityType: 'abi_document', entityId: entry.id, application: 'AE', status: 'ACCEPTED', respondedAt: ago(25), ...tx });
    await prisma.abiDocument.update({ where: { id: entry.id }, data: { cbpState: 'ON_FILE', status: 'SENT', entrySummaryStatus: 'ACCEPTED', releaseRequested: true, acceptedVersion: { payload: {}, releaseRequested: true, transmissionId: ae.id }, lastTransmissionId: ae.id, ...doc } as never });
    return { entry, ae };
  }

  it('is reported once after 20 minutes', async () => {
    const { entry, ae } = await accepted();
    await check();
    await check();
    const [notice, ...more] = await noticesOf(ae.id);
    expect(more).toHaveLength(0);
    expect(notice).toMatchObject({ abiDocumentId: entry.id, linkUrl: `/abi-documents/${entry.id}`, title: 'No cargo release answer from CBP for your entry' });
    expect(notice.message).toContain('accepted the entry summary');
    expect(notice.message).not.toContain('not released');
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it.each([
    ['CBP answered it', { cargoReleaseStatus: 'ACCEPTED' }, {}],
    ['no release was asked for', { releaseRequested: false }, {}],
    ['CBP ended the entry', { status: 'CANCELLED', entrySummaryStatus: 'CANCELLED' }, {}],
    ['a change is waiting, which is watched itself', { pendingAction: 'REPLACE' }, {}],
    ['it was accepted under an earlier version of the app', {}, { sendProtocol: null }],
    ['it was sent less than 20 minutes ago', {}, { createdAt: ago(10) }],
    ['CBP accepted the summary only a moment ago', {}, { respondedAt: ago(1) }],
  ])('is not reported when %s', async (_why, doc, tx) => {
    const { ae } = await accepted(doc, tx);
    await check();
    expect(await noticesOf(ae.id)).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('air waybills', () => {
  const air = async (over: object) => {
    const { org: o, user } = await org();
    return sent({ entityType: 'air_house_waybill', entityId: (await makeAirBill(o.id, user.id)).id, ...over });
  };

  it('never reports a report without an answer: CBP only answers what is wrong', async () => {
    const quiet = [await air({ application: 'FRI' }), await air({ application: 'FRC' }), await air({ application: 'FRX' }), await air({ entityType: 'air_cert_message', application: 'FDM' })];
    await check();
    for (const { id } of quiet) expect(await noticesOf(id)).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('reports an unconfirmed report and an unanswered status query, linking to the air page', async () => {
    const [report, query] = [await air({ application: 'FRI', status: 'UNKNOWN' }), await air({ application: 'FSQ' })];
    await check();
    for (const { id } of [report, query]) expect(await noticesOf(id)).toMatchObject([{ linkUrl: '/air-manifest', abiDocumentId: null, filingId: null }]);
  });
});

it('tells only staff about a bill lookup: whoever asked was told when it timed out', async () => {
  const tx = await sent({ entityType: 'manifest_query', application: 'CQ' });
  await check();
  await check();
  expect(await noticesOf(tx.id)).toHaveLength(0);
  expect(staffMail()).toContain('bill lookup, no answer from CBP');
  expect(sendMail).toHaveBeenCalledOnce();
});

describe('when silence may not mean that CBP is silent', () => {
  const answer = (over: object) => prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID(), rawText: 'x', ...over } as never });

  it('tells only staff, once, until the answers could be read', async () => {
    const tx = await isfSent();
    await check({ abi: false, air: true });
    await check({ abi: false, air: true });
    expect(await noticesOf(tx.id)).toHaveLength(0);
    expect(sendMail).toHaveBeenCalledOnce();
    expect(staffMail()).toContain('could not read');
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it('says nothing to anybody when the late answer then arrives', async () => {
    const tx = await isfSent();
    await check({ abi: false, air: true });
    await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status: 'ACCEPTED' } });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0);
  });

  it('an unread air queue says nothing about the others', async () => {
    const [isf, query] = [await isfSent(), await sent({ entityType: 'air_house_waybill', application: 'FSQ' })];
    await check({ abi: true, air: false });
    expect(await noticesOf(isf.id)).toHaveLength(1);
    expect(await noticesOf(query.id)).toHaveLength(0);
  });

  it('tells only staff when we hold an answer that did not settle it', async () => {
    const [tagged, untagged] = [await isfSent(), await isfSent()];
    await answer({ transmissionId: tagged.id });
    await answer({ userDataTag: untagged.userDataTag });
    await check();
    for (const { id } of [tagged, untagged]) expect(await noticesOf(id)).toHaveLength(0);
    expect(staffMail().match(/did not settle it/g)).toHaveLength(2);
    await check();
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it.each([
    ['an answer waiting to be applied', { application: 'SN' }, {}],
    ['an answer whose tag came back changed', { application: 'SN', userDataTag: 'CHANGED' }, { dispatchedAt: now }],
    ['a refusal of a whole batch that does not say whose', {}, { dispatchedAt: now }],
  ])('waits while we hold %s', async (_what, keys, settled) => {
    const tx = await isfSent();
    const row = await answer({ ...keys, ...settled, receivedAt: ago(10) });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0);
    expect(staffMail()).toContain(tx.id);
    await prisma.cbpInboundMessage.update({ where: { id: row.id }, data: { dispatchedAt: now, matchedEntityType: 'filing' } });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('stops waiting for a message our staff found is not the answer', async () => {
    const [tx, other] = [await isfSent(), await isfSent()];
    const row = await answer({ application: 'SN', dispatchedAt: now, receivedAt: ago(10) });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0);
    await prisma.cbpInboundMessage.update({ where: { id: row.id }, data: { reviewedAt: now } });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
    expect(await noticesOf(other.id)).toHaveLength(1);
  });

  it('waits for an air answer held back behind another, but only for air', async () => {
    const [isf, query] = [await isfSent(), await sent({ entityType: 'air_house_waybill', application: 'FSQ' })];
    await answer({ application: 'FSC', receivedAt: ago(10) });
    await check();
    expect(await noticesOf(isf.id)).toHaveLength(1);
    expect(await noticesOf(query.id)).toHaveLength(0);
  });

  it.each([
    ['came before the send', { application: 'SN', receivedAt: ago(60) }],
    ['answers another kind of send', { application: 'AX', receivedAt: ago(10) }],
    ['names something we never sent', { application: 'SO', dispatchedAt: now, receivedAt: ago(10) }],
  ])('a message that %s changes nothing', async (_what, row) => {
    const tx = await isfSent();
    await answer(row);
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it.each(['SO', 'SA', 'NS', 'SX'])('a CBP notice (%s) about the entry already on file is not an answer to its change', async (application) => {
    const tx = await isfSent({ application: 'AE', action: 'R' });
    await answer({ application, transmissionId: tx.id, dispatchedAt: now, matchedEntityType: 'abi_document', receivedAt: ago(10) });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('reports an unconfirmed delivery at once, whether or not the answers could be read', async () => {
    const tx = await isfSent({ status: 'UNKNOWN', sentAt: null, createdAt: ago(1) });
    await check({ abi: false, air: false });
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('an answer waiting for another of our sends changes nothing', async () => {
    const [tx, other] = [await isfSent(), await isfSent()];
    await answer({ application: 'SN', userDataTag: other.userDataTag, receivedAt: ago(10) });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('an answer nobody can place holds the notice back for two hours, not for good', async () => {
    const tx = await isfSent({ createdAt: ago(119), sentAt: ago(119) });
    await answer({ dispatchedAt: now, receivedAt: ago(100) });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(0);
    await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { createdAt: ago(121) } });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('an unreadable air message holds back air alone', async () => {
    const [isf, query] = [await isfSent(), await sent({ entityType: 'air_house_waybill', application: 'FSQ' })];
    await answer({ ...airEnvelopeKeys(['GARBLED']), dispatchedAt: now, receivedAt: ago(10) });
    await check();
    expect(await noticesOf(isf.id)).toHaveLength(1);
    expect(await noticesOf(query.id)).toHaveLength(0);
  });

  it('an unreadable message on the other queue does not hold back air', async () => {
    const query = await sent({ entityType: 'air_house_waybill', application: 'FSQ' });
    await answer({ dispatchedAt: now, receivedAt: ago(10) });
    await check();
    expect(await noticesOf(query.id)).toHaveLength(1);
  });

  it('does not call a delivery unconfirmed when CBP answered it', async () => {
    const tx = await isfSent({ status: 'UNKNOWN', sentAt: null });
    await answer({ userDataTag: tx.userDataTag, dispatchedAt: now });
    await check({ abi: false, air: false });
    expect(await noticesOf(tx.id)).toHaveLength(0);
    expect(staffMail()).toContain(tx.id);
  });
});

describe('what it calls the send', () => {
  it.each([
    ['SF', 'R', 'ISF change'], ['SF', 'D', 'ISF cancellation'], ['AE', 'R', 'entry change'],
  ])('%s %s is an %s, and CBP still has the original', async (application, action, what) => {
    const tx = await isfSent({ application, action, status: 'FAILED', sentAt: null, sendStartedAt: null, lastError: SEND_INTERRUPTED });
    await check();
    const [notice] = await noticesOf(tx.id);
    expect(notice.title).toBe(`Your ${what} was not sent to CBP`);
    expect(notice.message).toContain('What CBP already has is unchanged');
    expect(notice.message).not.toContain('did not receive');
  });
});

describe('an interrupted send that needs no notice any more', () => {
  const interrupted = { status: 'FAILED', sentAt: null, sendStartedAt: null, lastError: SEND_INTERRUPTED };

  it('because the user already sent it again', async () => {
    const tx = await isfSent(interrupted);
    await sent({ entityId: tx.entityId, sentAt: now, createdAt: ago(1) });
    expect(await check()).toBe(1);
    expect(await noticesOf(tx.id)).toHaveLength(0);
  });

  it('but a status question sent since does not replace an air report that never left', async () => {
    const { org: o, user } = await org();
    const bill = { entityType: 'air_house_waybill', entityId: (await makeAirBill(o.id, user.id)).id };
    const tx = await sent({ ...interrupted, ...bill, application: 'FRI' });
    await sent({ ...bill, application: 'FSQ', sentAt: now, createdAt: ago(1) });
    await check();
    expect(await noticesOf(tx.id)).toHaveLength(1);
  });

  it('because the draft was deleted', async () => {
    const tx = await sent(interrupted);
    expect(await check()).toBe(1);
    expect(await check()).toBe(0);
    expect(await noticesOf(tx.id)).toHaveLength(0);
  });
});

it('takes back "not confirmed" when it turns out it never left', async () => {
  const tx = await isfSent({ status: 'UNKNOWN', sentAt: null });
  await check();
  await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status: 'FAILED', lastError: 'refused' } });
  await check();
  await check();
  expect((await noticesOf(tx.id)).map((n) => n.title).sort()).toEqual(['Delivery to CBP not confirmed for your ISF', 'Your ISF was not sent to CBP']);
});

it('an answer that lands while others are being told is not called missing', async () => {
  const tx = await isfSent();
  sendMail.mockImplementationOnce(async () => {
    await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status: 'ACCEPTED' } });
    return true;
  });
  await check();
  expect(await noticesOf(tx.id)).toHaveLength(0);
});

it('leaves the time the send last changed alone', async () => {
  const tx = await isfSent();
  await check();
  expect((await prisma.cbpTransmission.findUniqueOrThrow({ where: { id: tx.id } })).updatedAt).toEqual(tx.updatedAt);
});

it('tells the customer an interrupted send never left, and does not bother staff', async () => {
  const tx = await isfSent({ status: 'FAILED', sentAt: null, sendStartedAt: null, lastError: SEND_INTERRUPTED });
  const refused = await isfSent({ status: 'FAILED', sentAt: null, lastError: 'mq-bridge unreachable' }); // the user saw this happen
  await check();
  await check();
  const notices = await noticesOf(tx.id);
  expect(notices).toMatchObject([{ title: 'Your ISF was not sent to CBP', linkUrl: `/shipments/${tx.entityId}` }]);
  expect(notices[0].message).toContain('send it again');
  expect(await noticesOf(refused.id)).toHaveLength(0);
  expect(sendMail).not.toHaveBeenCalled();
});

it.each([
  ['ACCEPTED', 'true', true],
  ['CONDITIONAL', 'true', true],
  ['ACCEPTED', 'false', false],
  ['REJECTED', 'true', null], // nothing on file to double
] as const)('staff hear of a send CBP answers though we called it not sent (%s, customers told: %s)', async (status, customers, told) => {
  env.CBP_ALERT_CUSTOMERS = customers;
  const tx = await isfSent({ status: 'FAILED', sentAt: null, sendStartedAt: null, lastError: SEND_INTERRUPTED });
  await check();
  sendMail.mockClear();
  await prisma.cbpTransmission.update({ where: { id: tx.id }, data: { status, respondedAt: now, lastError: null } });
  await check();
  await check();
  const about = staffMail().split('\n').filter((l) => l.includes(tx.id));
  expect(about).toHaveLength(told === null ? 0 : 1);
  if (told !== null) expect(about[0]).toContain('double filing');
  if (told !== null) expect(about[0].includes('told the customer to send it again')).toBe(told);
  expect(await noticesOf(tx.id)).toHaveLength(customers === 'true' ? 1 : 0);
});

it('tells only staff while customer alerts are switched off', async () => {
  env.CBP_ALERT_CUSTOMERS = 'false';
  const tx = await isfSent();
  const interrupted = await isfSent({ status: 'FAILED', sentAt: null, sendStartedAt: null, lastError: SEND_INTERRUPTED });
  await check();
  await check();
  for (const { id } of [tx, interrupted]) {
    expect(await noticesOf(id)).toHaveLength(0);
    expect(staffMail()).toContain(id);
  }
});

it('the release that adds these alerts does not send them for what is long past', async () => {
  const old = { createdAt: ago(600), sentAt: ago(600), sendProtocol: null };
  const past = [await isfSent(old), await isfSent({ ...old, status: 'UNKNOWN' }), await isfSent({ ...old, status: 'QUEUED', sentAt: null })];
  const recent = await isfSent();
  const migration = readFileSync(new URL('../../../../prisma/migrations/zp_cbp_alerts/migration.sql', import.meta.url), 'utf8');
  await prisma.$executeRawUnsafe(migration.slice(migration.indexOf('UPDATE')));
  await prisma.cbpTransmission.update({ where: { id: past[2].id }, data: { status: 'UNKNOWN' } }); // as the first sweep does
  await check();
  for (const { id } of past) expect(await noticesOf(id)).toHaveLength(0);
  expect(await noticesOf(recent.id)).toHaveLength(1);
  for (const { id } of past) expect(staffMail()).not.toContain(id);
});
