/**
 * GET /filings/same-bill: the ISF wizard warns when another live ISF in the
 * org already uses the bill, so a second draft for one shipment is caught
 * before it becomes a second filing (and a second set of reminders).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: { filing: { findMany: vi.fn(), count: vi.fn() } },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import router from '../filings.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = () =>
  (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/same-bill' && l.route.methods.get)!.route!.stack.at(-1)!.handle;

function call(query: Record<string, string>) {
  const res = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    set() { return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  return Promise.resolve(handler()({ query, user: { id: 'u1', orgId: 'o1', role: 'admin' } }, res, vi.fn())).then(() => res);
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.filing.findMany.mockResolvedValue([{ id: 'f2', status: 'draft', masterBol: 'MAEU1', houseBol: 'HCLA1', createdAt: new Date() }]);
  prisma.filing.count.mockResolvedValue(1);
});

describe('GET /filings/same-bill', () => {
  it('matches a house bill on the house number, in this org, skipping cancelled and deleted ISFs and the draft being edited', async () => {
    const res = await call({ masterBol: 'maeu1', houseBol: ' hcla1 ', excludeId: '7d2ee90b-8f97-4149-a087-f0b4e2cb6fe6' });
    const { where } = prisma.filing.findMany.mock.calls[0][0];
    expect(where).toEqual({
      orgId: 'o1',
      id: { not: '7d2ee90b-8f97-4149-a087-f0b4e2cb6fe6' },
      status: { not: 'cancelled' },
      cbpState: { not: 'DELETED' },
      houseBol: { equals: 'hcla1', mode: 'insensitive' },
    });
    expect(res.body.data).toHaveLength(1);
  });

  it('matches a regular bill on the master number when it has no house bill', async () => {
    await call({ masterBol: 'MAEU1' });
    const { where } = prisma.filing.findMany.mock.calls[0][0];
    expect(where.masterBol).toEqual({ equals: 'MAEU1', mode: 'insensitive' });
    expect(where.OR).toEqual([{ houseBol: null }, { houseBol: '' }]);
    expect(where.id).toBeUndefined();
  });

  it('reports the full count when more ISFs match than it lists', async () => {
    prisma.filing.count.mockResolvedValue(14);
    const res = await call({ houseBol: 'HCLA1' });
    expect(prisma.filing.count.mock.calls[0][0].where).toEqual(prisma.filing.findMany.mock.calls[0][0].where);
    expect(res.body.total).toBe(14);
  });

  it('returns nothing without a bill number and never queries', async () => {
    const res = await call({ masterBol: ' ' });
    expect(res.body).toEqual({ data: [], total: 0 });
    expect(prisma.filing.findMany).not.toHaveBeenCalled();
  });

  it('rejects a malformed draft id', async () => {
    const res = await call({ masterBol: 'MAEU1', excludeId: 'nope' });
    expect(res.statusCode).toBe(400);
  });
});
