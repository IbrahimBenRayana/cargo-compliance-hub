/** A CBP message that matches no filing: staff hear about it at once, and settle it with a reason. */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterAll, vi } from 'vitest';

const sendMail = vi.hoisted(() => vi.fn(async (_mail: { to: string; subject: string; text: string; html: string }) => true));
vi.mock('../../email.js', async (real) => ({ ...(await real<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import { makeOrg } from '../../../__dbtests__/fixtures.js';
import { dispatchPending } from '../dispatcher.js';
import { alertFailingMessages, alertUnmatchedMessages } from '../failingMessages.js';
import { reviewMessage } from '../reviewMessage.js';

const now = new Date();
const minute = (n: number) => new Date(now.getTime() + n * 60_000);

beforeEach(async () => {
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = 'TEST_DONE'`;
  sendMail.mockReset().mockResolvedValue(true);
});
afterAll(() => prisma.$disconnect());

const message = (over: Record<string, unknown> = {}) =>
  prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText: 'SECRET CARGO', application: 'UC', ...over } });
const unmatched = (over: Record<string, unknown> = {}) => message({ dispatchedAt: now, ...over });
const row = (id: string) => prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });
const alert = (at = now) => alertUnmatchedMessages('MOCK', at);

it('staff are told in the first check after it was handled, once, without what CBP wrote', async () => {
  const m = await message();
  expect(await alert()).toBe(0); // not handled yet
  await dispatchPending({ environment: 'MOCK', handlers: [async () => null] });
  expect(await alert()).toBe(1);
  expect(await alert(minute(1))).toBe(0);
  expect(sendMail).toHaveBeenCalledOnce();
  const { text, subject } = sendMail.mock.calls[0][0];
  expect(subject).toBe('[CBP] 1 message from CBP matches no filing');
  expect(text).toContain(m.id);
  expect(text).toContain('UC');
  expect(text).toContain('/admin/cbp');
  expect(text).not.toContain('SECRET');
});

it('staff are told again when the email could not be sent', async () => {
  await unmatched();
  sendMail.mockResolvedValueOnce(false);
  expect(await alert()).toBe(0);
  expect(await alert(minute(1))).toBe(1);
});

it.each([
  ['belongs to a filing', { matchedEntityType: 'filing', matchedEntityId: randomUUID() }],
  ['was split into its answers', { matchedEntityType: 'several_answers', matchedEntityId: randomUUID() }],
  ['came in another environment', { environment: 'CERT' }],
  ['was settled already', { reviewedAt: now }],
  ['is from long before we told staff at all', { dispatchedAt: minute(-8 * 24 * 60) }],
])('staff are not told about one that %s', async (_what, over) => {
  await unmatched(over);
  expect(await alert()).toBe(0);
});

it('staff are told about more than fit in one email in the next one', async () => {
  for (let i = 0; i < 51; i++) await unmatched();
  expect(await alert()).toBe(50);
  expect(await alert(minute(1))).toBe(1);
});

it('one that kept failing and then matches nothing is reported as that too', async () => {
  await message({ receivedAt: minute(-10) });
  const fails = async () => { throw new Error('blip'); };
  await dispatchPending({ environment: 'MOCK', handlers: [fails], now: minute(-9) });
  await dispatchPending({ environment: 'MOCK', handlers: [fails], now: minute(-1) });
  expect(await alertFailingMessages('MOCK', now)).toBe(1);
  await dispatchPending({ environment: 'MOCK', handlers: [async () => null] });
  expect(await alert()).toBe(1);
});

const user = makeOrg().then((o) => o.user);
const review = async (id: string) => reviewMessage({ id, reason: 'Meant for another filer', userId: (await user).id, ipAddress: '10.0.0.1', userAgent: 'test' });
const audits = (entityId: string) => prisma.auditLog.findMany({ where: { entityId, action: 'cbp.message_reviewed' } });

it('is settled once, with who and why in our own audit log', async () => {
  const m = await unmatched();
  expect(await Promise.all([review(m.id), review(m.id)])).toEqual(expect.arrayContaining(['done', 'not_open']));
  expect((await row(m.id)).reviewedAt).toBeInstanceOf(Date);
  expect(await audits(m.id)).toMatchObject([{ orgId: null, userId: (await user).id, entityType: 'cbp_inbound_message', newValue: { reason: 'Meant for another filer' }, ipAddress: '10.0.0.1' }]);
  expect(await alert()).toBe(0);
});

it.each([
  ['waits to be handled', { dispatchedAt: null }],
  ['belongs to a filing', { matchedEntityType: 'filing', matchedEntityId: randomUUID() }],
])('cannot be settled when it %s', async (_what, over) => {
  const m = await unmatched(over);
  expect(await review(m.id)).toBe('not_open');
  expect((await row(m.id)).reviewedAt).toBeNull();
  expect(await audits(m.id)).toHaveLength(0);
});

it('is not found when there is no such message', async () => {
  expect(await review(randomUUID())).toBe('not_found');
});
