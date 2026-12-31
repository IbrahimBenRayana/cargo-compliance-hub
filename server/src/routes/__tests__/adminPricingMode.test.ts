/**
 * An invoiced org can't be switched back to card billing while it still has
 * accrued (unbilled) shipments: card mode never charges them and invoicing
 * refuses card orgs, so they would never be billed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    $queryRaw: async () => [],
    subscription: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    shipmentCharge: { count: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: async (work: (tx: unknown) => unknown): Promise<unknown> => work(prisma),
  },
})) as unknown as { prisma: Record<string, Record<string, ReturnType<typeof vi.fn>>> };
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));

import router from '../admin.js';

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] };
}
const route = (router as unknown as { stack: Layer[] }).stack.find(
  (l) => l.route?.path === '/organizations/:id/pricing' && l.route.methods.put,
)!.route!;
const handle = route.stack[route.stack.length - 1].handle;

async function put(body: object) {
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  await handle({ params: { id: 'o1' }, body, user: { id: 'u1', isPlatformAdmin: true }, headers: {}, ip: '' }, res, vi.fn());
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const read of [prisma.subscription.findUnique, prisma.subscription.findUniqueOrThrow]) read.mockResolvedValue({ id: 's1', orgId: 'o1', billingMode: 'invoiced', plan: null });
  prisma.subscription.update.mockResolvedValue({ billingMode: 'card', plan: null });
});

describe('PUT /admin/organizations/:id/pricing billing mode', () => {
  it('refuses invoiced → card while accrued shipments are unbilled', async () => {
    prisma.shipmentCharge.count.mockResolvedValue(3);
    const res = await put({ isfCents: null, entryLinkedCents: null, entryOnlyCents: null, billingMode: 'card' });
    expect(res.statusCode).toBe(409);
    expect(prisma.shipmentCharge.count).toHaveBeenCalledWith({ where: { orgId: 'o1', status: 'accrued' } });
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it('allows the switch once nothing is accrued', async () => {
    prisma.shipmentCharge.count.mockResolvedValue(0);
    const res = await put({ isfCents: null, entryLinkedCents: null, entryOnlyCents: null, billingMode: 'card' });
    expect(res.statusCode).toBe(200);
    expect(prisma.subscription.update).toHaveBeenCalled();
  });
});

describe('PUT /admin/organizations/:id/pricing invoiced terms', () => {
  const PRICES = { isfCents: 500, entryLinkedCents: null, entryOnlyCents: null, billingMode: 'invoiced' };

  it.each([
    ['blank minimum', { monthlyMinimumCents: null, includedIsfs: 0 }, /monthly minimum/i],
    ['missing minimum', { includedIsfs: 0 }, /monthly minimum/i],
    ['blank included ISFs', { monthlyMinimumCents: 0, includedIsfs: null }, /included/i],
  ])('refuses a %s instead of filling in the pilot terms', async (_name, terms, message) => {
    const res = await put({ ...PRICES, ...terms });
    expect(res.statusCode).toBe(400);
    expect((res.body as { error: string }).error).toMatch(message);
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it('saves a $0 minimum as $0', async () => {
    const res = await put({ ...PRICES, monthlyMinimumCents: 0, includedIsfs: 0 });
    expect(res.statusCode).toBe(200);
    expect(prisma.subscription.update.mock.calls[0][0].data).toMatchObject({ monthlyMinimumCents: 0, includedIsfs: 0 });
  });

  it('keeps saved terms the request leaves out', async () => {
    prisma.subscription.findUnique.mockResolvedValue({ id: 's1', orgId: 'o1', billingMode: 'invoiced', plan: null, monthlyMinimumCents: 10000, includedIsfs: 5 });
    const res = await put(PRICES);
    expect(res.statusCode).toBe(200);
    expect(prisma.subscription.update.mock.calls[0][0].data).not.toHaveProperty('monthlyMinimumCents');
  });
});
