/**
 * Per-client Air AMS originator in the admin CBP setup: 7 letters/digits,
 * stored upper case, cleared with null, and never assigned to two orgs (an
 * originator is the Type-B address CBP gives one client).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => {
  const p = {
    organization: { findUnique: vi.fn() },
    auditLog: { create: vi.fn() },
    orgCbpConfig: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    $transaction: (work: (tx: unknown) => unknown) => work(p),
  };
  return { prisma: p };
});
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));

import router from '../admin.js';

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] };
}
const route = (router as unknown as { stack: Layer[] }).stack.find(
  (l) => l.route?.path === '/organizations/:id/cbp' && l.route.methods.put,
)!.route!;
const handle = route.stack[route.stack.length - 1].handle;

async function put(body: object) {
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  await handle({ params: { id: 'o1' }, body, user: { id: 'u1', isPlatformAdmin: true }, headers: {}, ip: '' }, res, vi.fn());
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.organization.findUnique.mockResolvedValue({ id: 'o1' });
  prisma.orgCbpConfig.findFirst.mockResolvedValue(null);
  prisma.orgCbpConfig.findUnique.mockResolvedValue(null);
  prisma.orgCbpConfig.upsert.mockImplementation(async ({ update }: { update: object }) => ({ orgId: 'o1', ...update }));
});

describe('PUT /admin/organizations/:id/cbp airAmsOriginator', () => {
  it('stores the originator upper case', async () => {
    const res = await put({ airAmsOriginator: ' abc1234 ' });
    expect(res.statusCode).toBe(200);
    expect(prisma.orgCbpConfig.upsert.mock.calls[0][0].update).toMatchObject({ airAmsOriginator: 'ABC1234' });
  });

  it('refuses anything but 7 letters or digits', async () => {
    for (const bad of ['ABC123', 'ABC12345', 'ABC-123']) {
      expect((await put({ airAmsOriginator: bad })).statusCode).toBe(400);
    }
    expect(prisma.orgCbpConfig.upsert).not.toHaveBeenCalled();
  });

  it('refuses an originator already assigned to another organization', async () => {
    prisma.orgCbpConfig.findFirst.mockResolvedValue({ orgId: 'o2' });
    const res = await put({ airAmsOriginator: 'ABC1234' });
    expect(res.statusCode).toBe(409);
    expect(prisma.orgCbpConfig.findFirst).toHaveBeenCalledWith({ where: { airAmsOriginator: 'ABC1234', orgId: { not: 'o1' } }, select: { orgId: true } });
    expect(prisma.orgCbpConfig.upsert).not.toHaveBeenCalled();
  });

  it('clears the originator with null and leaves it alone when absent', async () => {
    await put({ airAmsOriginator: null });
    expect(prisma.orgCbpConfig.upsert.mock.calls[0][0].update).toMatchObject({ airAmsOriginator: null });
    await put({ notes: 'x' });
    expect(prisma.orgCbpConfig.upsert.mock.calls[1][0].update).not.toHaveProperty('airAmsOriginator');
  });
});
