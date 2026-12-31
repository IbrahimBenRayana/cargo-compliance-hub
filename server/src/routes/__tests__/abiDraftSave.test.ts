/** PATCH /abi-documents/:id: a half-typed draft saves, and a refusal says why. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { prisma } = vi.hoisted(() => {
  const tables = { cargoRelease: { findUnique: vi.fn(async () => null) }, abiDocument: { findFirst: vi.fn(), update: vi.fn() }, $queryRaw: vi.fn(async () => []) };
  return { prisma: { ...tables, $transaction: async (run: (tx: unknown) => unknown) => run(tables) } };
});
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/importerProfiles.js', () => ({ rememberImporter: vi.fn(async () => undefined) }));

import router from '../abiDocuments.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/:id' && l.route.methods.patch)!.route!.stack.at(-1)!.handle;

async function patch(payload: unknown) {
  const res = {
    statusCode: 200, body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  await handler({ headers: {}, params: { id: 'd1' }, body: { payload }, user: { id: 'u1', orgId: 'o1', email: 'a@b.c' } }, res, vi.fn());
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.abiDocument.findFirst.mockResolvedValue({ id: 'd1', status: 'DRAFT', pendingAction: null, payload: { entryType: '01' } });
  prisma.abiDocument.update.mockImplementation(async ({ data }) => ({ id: 'd1', ...data }));
});

describe('PATCH /abi-documents/:id', () => {
  it('saves an empty invoice line and a half-typed entry number', async () => {
    const manifest = [{ invoices: [{ items: [{ sku: '', htsNumber: '85', quantity1: '' }] }] }];
    const res = await patch({ entryNumber: 'S7P-1', manifest });
    expect(res.statusCode).toBe(200);
    expect(prisma.abiDocument.update.mock.calls[0][0].data).toMatchObject({ entryNumber: null, payload: { entryNumber: 'S7P-1', manifest } });
  });

  it('names the field when the data cannot be stored', async () => {
    const res = await patch({ firms: 12 });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/^Not saved\. FIRMS code: /);
  });

  it('says so when the entry number is on another entry', async () => {
    prisma.abiDocument.update.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    const res = await patch({ entryNumber: 'S7P-1234567-8' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe('Not saved. Entry number S7P-1234567-8 is already on another entry.');
  });
});
