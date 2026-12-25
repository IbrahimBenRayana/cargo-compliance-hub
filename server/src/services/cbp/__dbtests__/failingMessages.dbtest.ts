/** A stored CBP message whose handling keeps failing: it never holds back the others, and staff hear about it. */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterAll, vi } from 'vitest';

const sendMail = vi.hoisted(() => vi.fn(async (_mail: { to: string; subject: string; text: string; html: string }) => true));
vi.mock('../../email.js', async (real) => ({ ...(await real<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import { dispatchPending, NotYetError } from '../dispatcher.js';
import { processInbound } from '../inboundJob.js';
import { cbpTransport } from '../transport.js';
import { alertFailingMessages } from '../failingMessages.js';

const start = new Date();
const minute = (n: number) => new Date(start.getTime() + n * 60_000);

beforeEach(async () => {
  await prisma.$executeRaw`UPDATE cbp_inbound_messages SET dispatched_at = now(), matched_entity_type = 'TEST_DONE'`;
  sendMail.mockReset().mockResolvedValue(true);
});
afterAll(() => prisma.$disconnect());

const message = (rawText: string, receivedAt: Date) =>
  prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText, application: 'AX', receivedAt } });
const now = (id: string) => prisma.cbpInboundMessage.findUniqueOrThrow({ where: { id } });

/** Handles everything but the messages that say BAD, and keeps what it was given. */
function handler() {
  const seen: string[] = [];
  return { seen, handle: async (row: { lines: string[] }) => { seen.push(row.lines[0]); if (row.lines[0] === 'BAD') throw new Error('cannot handle it'); return null; } };
}
const run = (handle: ReturnType<typeof handler>['handle'], at: Date, limit?: number) => dispatchPending({ environment: 'MOCK', handlers: [handle], now: at, limit });

it('handles a new message even when more old ones keep failing than fit in a run', async () => {
  for (let i = 0; i < 5; i++) await message('BAD', minute(-10));
  const { handle } = handler();
  await run(handle, minute(0), 3);
  await run(handle, minute(1), 3);
  const good = await message('GOOD', minute(1));
  await run(handle, minute(2), 3);
  expect((await now(good.id)).dispatchedAt).not.toBeNull();
});

it('handles the messages of a run in the order CBP sent them, a failed one included', async () => {
  await message('BAD', minute(-3));
  await run(handler().handle, minute(-2));
  await message('LATER', minute(-1));
  const { seen, handle } = handler();
  await run(handle, minute(0));
  expect(seen).toEqual(['BAD', 'LATER']);
});

it('tries every failing message in turn, also when there are more than fit in a run', async () => {
  const bad = [];
  for (let i = 0; i < 5; i++) bad.push(await message('BAD', minute(-10 + i)));
  for (let m = 0; m < 4; m++) await run(handler().handle, minute(m), 3);
  for (const { id } of bad) expect((await now(id)).triedAt!.getTime()).toBeGreaterThanOrEqual(minute(2).getTime());
});

it('an air answer that keeps failing is in every run, so that later ones for its shipment wait', async () => {
  const air = (rawText: string, at: Date) => prisma.cbpInboundMessage.create({ data: { environment: 'MOCK', mqMessageId: randomUUID().replaceAll('-', ''), rawText, application: 'FER', receivedAt: at } });
  for (let i = 0; i < 5; i++) await air('BAD', minute(-10 + i));
  for (let m = 0; m < 3; m++) {
    const { seen, handle } = handler();
    await dispatchPending({ environment: 'MOCK', scope: 'air', handlers: [handle], now: minute(m), limit: 5 });
    expect(seen).toHaveLength(5);
  }
  const { seen, handle } = handler();
  await dispatchPending({ environment: 'MOCK', scope: 'air', handlers: [handle], now: minute(4), limit: 1 });
  expect(seen).toHaveLength(5);
});

it('is handled as usual once it can be, and nothing is left of the failure', async () => {
  const bad = await message('BAD', minute(-1));
  await run(handler().handle, minute(0));
  await run(async () => null, minute(1));
  expect(await now(bad.id)).toMatchObject({ dispatchedAt: expect.any(Date), parseError: null, failingSince: null });
});

it('staff are told once, after five minutes, without what CBP wrote', async () => {
  const bad = await message('BAD', minute(-1));
  const { handle } = handler();
  // Many tries in a short time, as when somebody waits for an answer.
  for (let i = 0; i < 10; i++) await run(handle, minute(i / 10));
  expect(await alertFailingMessages('MOCK', minute(1))).toBe(0);
  await run(handle, minute(5));
  expect(await alertFailingMessages('MOCK', minute(5))).toBe(1);
  expect(await alertFailingMessages('MOCK', minute(6))).toBe(0);
  expect(sendMail).toHaveBeenCalledOnce();
  const { text } = sendMail.mock.calls[0][0];
  expect(text).toContain(bad.id);
  expect(text).toContain('AX');
  expect(text).not.toContain('BAD');
  expect(text).not.toContain('cannot handle it');
});

it('staff are not told after one failure and a time in which nothing was tried', async () => {
  await message('BAD', minute(-1));
  await run(handler().handle, minute(0));
  expect(await alertFailingMessages('MOCK', minute(30))).toBe(0);
  await run(handler().handle, minute(31));
  expect(await alertFailingMessages('MOCK', minute(31))).toBe(1);
});

it('one that failed once and only waits since is not reported', async () => {
  await message('WAITS', minute(-1));
  await run(async () => { throw new Error('database blip'); }, minute(0));
  for (let m = 1; m < 10; m++) await run(async () => { throw new NotYetError('behind another'); }, minute(m));
  expect(await alertFailingMessages('MOCK', minute(10))).toBe(0);
});

it('slow failures leave time for new messages', async () => {
  for (let i = 0; i < 5; i++) await message('BAD', minute(-10 + i));
  await run(handler().handle, minute(0));
  await message('GOOD', minute(0));
  const seen: string[] = [];
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  await run(async (row) => { seen.push(row.lines[0]); if (row.lines[0] !== 'BAD') return null; clock += 15_000; throw new Error('timed out'); }, minute(1));
  vi.restoreAllMocks();
  expect(seen).toEqual(['BAD', 'BAD', 'GOOD']);
});

it('messages left by a slow run are all tried again once handling is fast', async () => {
  for (let i = 0; i < 5; i++) await message('BAD', minute(-10 + i));
  await run(handler().handle, minute(0));
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  await run(async () => { clock += 15_000; throw new Error('timed out'); }, minute(1));
  const { seen, handle } = handler();
  await run(handle, minute(2));
  vi.restoreAllMocks();
  expect(seen).toHaveLength(5);
});

it('slow failures all get their turn', async () => {
  const bad = [];
  for (let i = 0; i < 5; i++) bad.push(await message('BAD', minute(-10 + i)));
  await run(handler().handle, minute(0));
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  for (let m = 1; m < 4; m++) await run(async () => { clock += 15_000; throw new Error('timed out'); }, minute(m));
  vi.restoreAllMocks();
  for (const { id } of bad) expect((await now(id)).triedAt!.getTime()).toBeGreaterThan(minute(0).getTime());
});

it('whoever asked hears that the queue could not be read, also when handling fails too', async () => {
  vi.spyOn(cbpTransport, 'browse').mockRejectedValue(new Error('queue down'));
  vi.spyOn(prisma.cbpInboundMessage, 'findMany').mockRejectedValue(new Error('database down'));
  await expect(processInbound()).rejects.toThrow('queue down');
  vi.restoreAllMocks();
});

it('stored messages are handled while the queue cannot be read', async () => {
  const stored = await message('GOOD', minute(-1));
  vi.spyOn(cbpTransport, 'browse').mockRejectedValue(new Error('queue down'));
  await expect(processInbound()).rejects.toThrow('queue down');
  vi.restoreAllMocks();
  expect((await now(stored.id)).dispatchedAt).not.toBeNull();
});

it('one that only waits for something else is not reported', async () => {
  const waits = await message('WAITS', minute(-1));
  for (let m = 0; m < 10; m++) await run(async () => { throw new NotYetError('still being sent'); }, minute(m));
  expect(await alertFailingMessages('MOCK', minute(10))).toBe(0);
  expect((await now(waits.id)).dispatchedAt).toBeNull();
});

it.each([['says no', () => sendMail.mockResolvedValueOnce(false)], ['breaks', () => sendMail.mockRejectedValueOnce(new Error('smtp'))]])('staff are told later when the mail server %s', async (_how, fail) => {
  await message('BAD', minute(-1));
  for (const m of [0, 5]) await run(handler().handle, minute(m));
  fail();
  await alertFailingMessages('MOCK', minute(5)).catch(() => {});
  expect(await alertFailingMessages('MOCK', minute(6))).toBe(1);
});
