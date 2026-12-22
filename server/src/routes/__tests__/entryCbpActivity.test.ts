/** GET /abi-documents/:id/cbp: a cancelled entry is not waiting for CBP, so it is never "overdue". */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: { abiDocument: { findFirst: vi.fn() }, cbpTransmission: { findMany: vi.fn() } },
}));
vi.mock('../../config/database.js', () => ({ prisma }));

import router from '../abiDocuments.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/:id/cbp' && l.route.methods.get)!.route!.stack.at(-1)!.handle;

async function overdue(status: string): Promise<boolean> {
  prisma.abiDocument.findFirst.mockResolvedValue({ id: 'd1', status });
  let body: { transmissions: { overdue: boolean }[] } | undefined;
  await handler({ params: { id: 'd1' }, user: { orgId: 'o1' } }, { json: (b: typeof body) => { body = b; } }, vi.fn());
  return body!.transmissions[0].overdue;
}

beforeEach(() => {
  prisma.cbpTransmission.findMany.mockResolvedValue([
    { id: 't1', status: 'SENT', sentAt: new Date('2026-10-27T12:00:00Z'), createdAt: new Date('2026-10-27T12:00:00Z'), respondedAt: null, inbound: [] },
  ]);
});

describe('GET /abi-documents/:id/cbp', () => {
  it('flags an unanswered transmission while the entry is live', async () => {
    expect(await overdue('SENT')).toBe(true);
  });
  it('does not flag it once the entry is cancelled', async () => {
    expect(await overdue('CANCELLED')).toBe(false);
  });
});
