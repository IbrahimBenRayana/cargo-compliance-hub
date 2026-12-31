/** A draft started from a template keeps who files it. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => {
  const tables = { filingTemplate: { findFirst: vi.fn() }, filing: { create: vi.fn(async (a: { data: Record<string, unknown> }) => ({ id: 'f1', ...a.data })) }, auditLog: { create: vi.fn() } };
  return { prisma: { ...tables, $transaction: async (run: (tx: unknown) => unknown) => run(tables) } };
});
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));

import router from '../templates.js';

interface Layer { route?: { path: string; stack: { handle: (...a: unknown[]) => unknown }[] } }
const apply = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/:id/apply')!.route!.stack.at(-1)!.handle;
const res = () => ({ statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json: vi.fn() });

const applied = async (templateData: Record<string, unknown>) => {
  prisma.filingTemplate.findFirst.mockResolvedValue({ id: 't1', orgId: 'o1', name: 'Lane', filingType: 'ISF-10', templateData });
  await apply({ user: { id: 'u1', orgId: 'o1' }, headers: {}, params: { id: 't1' } }, res(), vi.fn());
  return prisma.filing.create.mock.calls[0][0].data;
};

beforeEach(() => vi.clearAllMocks());

describe('POST /templates/:id/apply', () => {
  it.each(['CLIENT', 'SIGMA'])('keeps the filer the template was saved with (%s)', async (mode) => {
    expect(await applied({ isfFilerMode: mode })).toMatchObject({ isfFilerMode: mode });
  });

  it('keeps the house bill issuer the template was saved with', async () => {
    expect(await applied({ scacCode: 'MAEU', houseBillScac: 'HLCU' })).toMatchObject({ scacCode: 'MAEU', houseBillScac: 'HLCU' });
  });

  it('leaves the organization default when the template names no filer, or one that does not exist', async () => {
    expect((await applied({})).isfFilerMode).toBeNull();
    prisma.filing.create.mockClear();
    expect((await applied({ isfFilerMode: 'SOMEONE' })).isfFilerMode).toBeNull();
  });
});
