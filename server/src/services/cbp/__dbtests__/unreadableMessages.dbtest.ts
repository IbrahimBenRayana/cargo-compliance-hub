/** CBP messages we cannot read: their bytes are kept, staff hear about them, and the ones behind them get through. */
import { randomBytes } from 'node:crypto';
import { it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

const sendMail = vi.hoisted(() => vi.fn(async (_mail: { to: string; subject: string; text: string; html: string }) => true));
vi.mock('../../email.js', async (real) => ({ ...(await real<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import type { BrowsedMessage } from '../../../abi-engine/transport/contract.js';
import { alertUnreadableMessages } from '../failingMessages.js';
import { pullInbound } from '../inbound.js';
import { answersRead } from '../inboundJob.js';
import { reviewUnreadable } from '../reviewMessage.js';
import { makeOrg } from '../../../__dbtests__/fixtures.js';

beforeEach(async () => {
  await prisma.cbpUnreadableMessage.updateMany({ data: { staffAlertedAt: new Date() } });
  sendMail.mockReset().mockResolvedValue(true);
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => prisma.$disconnect());

const msgId = () => randomBytes(24).toString('hex');
const base64 = (text: string) => Buffer.from(text).toString('base64');
const good = (): BrowsedMessage => ({ msgId: msgId(), lines: ['GOOD'], raw: base64('GOOD') });
const garbled = (raw?: string): BrowsedMessage => ({ msgId: msgId(), lines: [], raw, unreadable: { reasonCode: 2119, ccsid: 37 } });

async function pull(...messages: BrowsedMessage[]) {
  const ack = vi.fn(async (ids: string[]) => ({ acked: ids, missing: [] as string[] }));
  const run = () => pullInbound({ transport: { browse: async () => ({ messages, emptied: true }), ack }, environment: 'MOCK' });
  return { run, acked: () => ack.mock.calls.flatMap(([ids]) => ids) };
}
const kept = (id: string) => prisma.cbpUnreadableMessage.findUnique({ where: { environment_mqMessageId: { environment: 'MOCK', mqMessageId: id } } });
const stored = (id: string) => prisma.cbpInboundMessage.findUnique({ where: { environment_mqMessageId_part: { environment: 'MOCK', mqMessageId: id, part: 0 } } });

it('keeps the bytes of a message MQ could not read once, and leaves it on the queue', async () => {
  const bad = garbled(base64('\u00c1\u00c2'));
  const next = good();
  const { run, acked } = await pull(bad, next);
  await run();
  await run();
  expect(await kept(bad.msgId)).toMatchObject({ reasonCode: 2119, ccsid: 37 });
  expect(Buffer.from((await kept(bad.msgId))!.raw!).toString('base64')).toBe(bad.raw);
  expect(acked()).not.toContain(bad.msgId);
  expect(await stored(bad.msgId)).toBeNull();
  expect(await stored(next.msgId)).not.toBeNull();
});

it('keeps the bytes when they come with a later pull', async () => {
  const bad = garbled();
  await (await pull(bad)).run();
  expect((await kept(bad.msgId))!.raw).toBeNull();
  await (await pull({ ...bad, raw: base64('x') })).run();
  expect(Buffer.from((await kept(bad.msgId))!.raw!).toString()).toBe('x');
});

it('still stores the readable ones when the unreadable one cannot be kept', async () => {
  vi.spyOn(prisma.cbpUnreadableMessage, 'findMany').mockRejectedValue(new Error('down'));
  const next = good();
  const { run, acked } = await pull(garbled(base64('x')), next);
  await run();
  expect(acked()).toEqual([next.msgId]);
});

it('stores a message with a character the database refuses, as a blank, with its original bytes', async () => {
  const odd: BrowsedMessage = { msgId: msgId(), lines: ['A\u0000B'], raw: base64('A\u0000B') };
  const next = good();
  const { run, acked } = await pull(odd, next);
  await run();
  expect((await stored(odd.msgId))!.rawText).toBe('A B');
  expect(Buffer.from((await kept(odd.msgId))!.raw!).toString()).toBe('A\u0000B');
  expect(acked()).toEqual([odd.msgId, next.msgId]);
});

it('keeps the original of a message whose bytes are not proper text', async () => {
  const bytes = Buffer.from([0x41, 0xe9, 0x42]);
  const odd: BrowsedMessage = { msgId: msgId(), lines: [bytes.toString('utf8')], raw: bytes.toString('base64') };
  const accented: BrowsedMessage = { msgId: msgId(), lines: ['é \uFFFD'], raw: base64('é \uFFFD') };
  const { run, acked } = await pull(odd, accented);
  await run();
  expect(Buffer.from((await kept(odd.msgId))!.raw!)).toEqual(bytes);
  expect(await kept(accented.msgId)).toBeNull();
  expect(acked()).toEqual([odd.msgId, accented.msgId]);
});

it.each([['A\u0000B', 'A B', 0x00], ['A\uFFFDB', 'A\uFFFDB', 0xe9]])('without the bytes, an altered message is handled but stays on the queue until they come (%j)', async (sent, text, byte) => {
  const odd: BrowsedMessage = { msgId: msgId(), lines: [sent] };
  const next = good();
  const early = await pull(odd, next);
  await early.run();
  expect((await stored(odd.msgId))!.rawText).toBe(text);
  expect((await kept(odd.msgId))!.raw).toBeNull();
  expect(early.acked()).toEqual([next.msgId]);
  const bytes = Buffer.from([0x41, byte, 0x42]);
  const late = await pull({ ...odd, raw: bytes.toString('base64') });
  await late.run();
  expect(Buffer.from((await kept(odd.msgId))!.raw!)).toEqual(bytes);
  expect(late.acked()).toEqual([odd.msgId]);
});

it('says when the original is missing or cut', async () => {
  await (await pull(garbled(), garbled(base64('x')), garbled(Buffer.alloc(4 * 1024 * 1024, 0xc1).toString('base64')))).run();
  expect(await alertUnreadableMessages('MOCK')).toBe(3);
  const lines = sendMail.mock.calls[0][0].text.split('\n').slice(1);
  expect(lines.map((l) => /original (not kept|kept|cut)/.exec(l)?.[1]).sort()).toEqual(['cut', 'kept', 'not kept']);
});

it('does not take such a message off the queue before its original is kept', async () => {
  vi.spyOn(prisma.cbpUnreadableMessage, 'findMany').mockRejectedValue(new Error('down'));
  const odd: BrowsedMessage = { msgId: msgId(), lines: ['A\u0000B'], raw: base64('A\u0000B') };
  const { run, acked } = await pull(odd);
  await expect(run()).rejects.toThrow('down');
  expect(acked()).toEqual([]);
  expect(await stored(odd.msgId)).toBeNull();
});

it('tells staff once about each, without its content, and again later when the email failed', async () => {
  const bad = garbled(base64('SECRET'));
  await (await pull(bad)).run();
  sendMail.mockResolvedValueOnce(false);
  expect(await alertUnreadableMessages('MOCK')).toBe(0);
  expect(await alertUnreadableMessages('MOCK')).toBe(1);
  expect(await alertUnreadableMessages('MOCK')).toBe(0);
  const { text } = sendMail.mock.calls[1][0];
  expect(text).toContain(bad.msgId);
  expect(text).toContain('2119');
  expect(text).not.toMatch(/SECRET|U0VDUkVU/);
});

it('never deletes or changes what was received', async () => {
  const bad = garbled(base64('x'));
  await (await pull(bad)).run();
  const { id } = (await kept(bad.msgId))!;
  await expect(prisma.cbpUnreadableMessage.delete({ where: { id } })).rejects.toThrow();
  await expect(prisma.cbpUnreadableMessage.update({ where: { id }, data: { raw: Buffer.from('y') } })).rejects.toThrow();
});

it('stops standing for a possible answer once our staff settled it, and only then', async () => {
  const { user } = await makeOrg();
  const [bad, other] = [garbled(base64('x')), garbled(base64('y'))];
  const { run } = await pull(bad, other);
  const read = async () => answersRead({ pull: await run() } as never).abi;
  const settle = async (m: BrowsedMessage) => reviewUnreadable({ id: (await kept(m.msgId))!.id, reason: 'CBP says it was not for us', userId: user.id });
  expect(await read()).toBe(false);
  expect(await settle(bad)).toBe('done');
  expect(await read()).toBe(false); // the other one
  expect(await settle(other)).toBe('done');
  expect(await read()).toBe(true);
  expect(await settle(other)).toBe('not_open');
  expect(await prisma.auditLog.findFirst({ where: { entityId: (await kept(bad.msgId))!.id } })).toMatchObject({ orgId: null, userId: user.id, action: 'cbp.message_reviewed', entityType: 'cbp_unreadable_message', newValue: { reason: 'CBP says it was not for us' } });
});

it('counts them all as a possible answer, and still stores the others, when it cannot look up which were settled', async () => {
  vi.spyOn(prisma.cbpUnreadableMessage, 'count').mockRejectedValue(new Error('down'));
  const next = good();
  const { run, acked } = await pull(garbled(base64('x')), next);
  expect(await run()).toMatchObject({ unreadable: 1, stored: 1 });
  expect(acked()).toEqual([next.msgId]);
});
