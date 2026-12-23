/** GET /fda/product-codes: the product code picker's search (FDA PGA spec, task 10). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { search } = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('../../config/database.js', () => ({ prisma: {} }));
vi.mock('../../services/pga/fda/reference/knownCodeStore.js', () => ({ searchProductCodes: search }));

import router from '../fdaReference.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (path: string) =>
  (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods.get)!.route!.stack.at(-1)!.handle;

function call(query: Record<string, string>) {
  const res = {
    statusCode: 200, headers: {} as Record<string, string>, body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    set(name: string, value: string) { this.headers[name] = value; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  return Promise.resolve(handler('/product-codes')({ query, user: { id: 'u1', orgId: 'o1' } }, res, vi.fn())).then(() => res);
}

beforeEach(() => {
  vi.clearAllMocks();
  search.mockResolvedValue({ industries: null, usedBefore: [], known: [] });
});

describe('GET /fda/product-codes', () => {
  it("searches within the caller's org, never another's", async () => {
    const res = await call({ q: 'lipstick', program: 'COS', limit: '10' });
    expect(search).toHaveBeenCalledWith({}, { orgId: 'o1', q: 'lipstick', program: 'COS', limit: 10 });
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
  });

  it('refuses malformed parameters', async () => {
    expect((await call({ program: 'cosmetics' })).statusCode).toBe(400);
    expect((await call({ q: 'x'.repeat(81) })).statusCode).toBe(400);
    expect((await call({ limit: '500' })).statusCode).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });
});
