/** POST /compliance/rejection-coach and /draft-review when the AI provider refuses: say AI is unavailable, not "try again in a moment". */
import { beforeEach, expect, it, vi } from 'vitest';

const { prisma, ai } = vi.hoisted(() => ({
  prisma: { filing: { findFirst: vi.fn() } },
  ai: { isConfigured: () => true, getStatus: vi.fn(), complete: vi.fn(), stream: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/ai.js', () => ai);

import router from '../compliance.js';

interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (path: string) => (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!.stack.at(-1)!.handle;

async function run(path: string) {
  const out: string[] = [];
  const res = { set: vi.fn(), flushHeaders: vi.fn(), write: (s: string) => out.push(s), end: vi.fn(), status() { return this; }, json: vi.fn() };
  await handler(path)({ user: { id: 'u1', orgId: 'o1' }, body: { filingId: '3f1b2c4d-0000-4000-8000-000000000001' } }, res, vi.fn());
  return out.join('');
}

beforeEach(() => {
  // eslint-disable-next-line require-yield
  ai.stream.mockImplementation(async function* () { throw Object.assign(new Error('AI is not available right now.'), { code: 'ai_unavailable' }); });
});

it.each([['/rejection-coach', 'rejected'], ['/draft-review', 'draft']])('%s says AI is unavailable', async (path, status) => {
  prisma.filing.findFirst.mockResolvedValue({ id: 'f1', status, filingType: 'ISF-10', rejectionReason: 'BOND NOT ON FILE', commodities: [] });
  const wire = await run(path);
  expect(wire).toContain('"code":"ai_unavailable"');
  expect(wire).toContain('AI is unavailable right now.');
  expect(wire).not.toContain('in a moment');
});
