/** A stored CBP message whose handling keeps failing: it never holds back the others, and staff hear about it. */
import { randomUUID } from 'node:crypto';
import { it, expect, beforeEach, afterAll, vi } from 'vitest';

const sendMail = vi.hoisted(() => vi.fn(async (_mail: { to: string; subject: string; text: string; html: string }) => true));
vi.mock('../../email.js', async (real) => ({ ...(await real<object>()), sendMail }));

import { prisma } from '../../../config/database.js';
import { dispatchPending } from '../dispatcher.js';
import { ALERT_AFTER, alertFailingMessages } from '../failingMessages.js';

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
  for (let i = 0; i < 3; i++) await message('BAD', minute(-10));
  const { handle } = handler();
  await run(handle, minute(0), 3);
  const good = await message('GOOD', minute(0));
  await run(handle, minute(1), 3);
  expect((await now(good.id)).dispatchedAt).not.toBeNull();
});

it('handles the messages of a run in the order CBP sent them, a failed one included', async () => {
  const bad = await message('BAD', minute(-3));
  await run(handler().handle, minute(-2));
  await message('LATER', minute(-1));
  const { seen, handle } = handler();
  await run(handle, minute(0));
  expect(seen).toEqual(['BAD', 'LATER']);
  expect((await now(bad.id)).failedAttempts).toBe(2);
});

it('is tried every minute at first, then less often, but at least every hour and never given up', async () => {
  await message('BAD', minute(-1));
  const { seen, handle } = handler();
  const tried: number[] = [];
  for (let m = 0; m < 400; m++) {
    const before = seen.length;
    await run(handle, minute(m));
    if (seen.length > before) tried.push(m);
  }
  expect(tried.slice(0, 5)).toEqual([0, 1, 2, 3, 4]);
  const gaps = tried.slice(1).map((m, i) => m - tried[i]);
  expect(Math.max(...gaps)).toBe(60);
  expect(tried.length).toBeLessThan(20);
  expect(tried[tried.length - 1]).toBeGreaterThanOrEqual(340);
});

it('is handled as usual once it can be, and nothing is left of the failure', async () => {
  const bad = await message('BAD', minute(-1));
  for (let m = 0; m < 5; m++) await run(handler().handle, minute(m));
  expect((await now(bad.id)).retryAt).not.toBeNull();
  await run(async () => null, minute(10));
  expect(await now(bad.id)).toMatchObject({ dispatchedAt: expect.any(Date), parseError: null, retryAt: null });
});

it('staff are told once, after a few tries, without what CBP wrote', async () => {
  const bad = await message('BAD', minute(-1));
  const { handle } = handler();
  for (let m = 0; m < ALERT_AFTER - 1; m++) await run(handle, minute(m));
  expect(await alertFailingMessages('MOCK')).toBe(0);
  await run(handle, minute(ALERT_AFTER));
  expect(await alertFailingMessages('MOCK')).toBe(1);
  expect(await alertFailingMessages('MOCK')).toBe(0);
  expect(sendMail).toHaveBeenCalledOnce();
  const { text } = sendMail.mock.calls[0][0];
  expect(text).toContain(bad.id);
  expect(text).toContain('AX');
  expect(text).not.toContain('BAD');
});

it.each([['says no', () => sendMail.mockResolvedValueOnce(false)], ['breaks', () => sendMail.mockRejectedValueOnce(new Error('smtp'))]])('staff are told later when the mail server %s', async (_how, fail) => {
  await message('BAD', minute(-1));
  for (let m = 0; m < 5; m++) await run(handler().handle, minute(m));
  fail();
  await alertFailingMessages('MOCK').catch(() => {});
  expect(await alertFailingMessages('MOCK')).toBe(1);
});
