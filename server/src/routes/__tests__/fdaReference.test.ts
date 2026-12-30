/** GET /fda/product-codes: the product code picker's search (FDA PGA spec, task 10). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { search, suggest, audit, env } = vi.hoisted(() => ({ search: vi.fn(), suggest: vi.fn(), audit: vi.fn(), env: { FDA_SUGGEST: 'staff' } }));
vi.mock('../../config/database.js', () => ({ prisma: {} }));
vi.mock('../../config/env.js', () => ({ env }));
vi.mock('../../services/pga/fda/reference/knownCodeStore.js', () => ({ searchProductCodes: search }));
vi.mock('../../services/pga/fda/suggest/suggest.js', () => ({ suggestProductCode: suggest }));
vi.mock('../../services/pga/fda/suggest/retrieve.js', () => ({ knownCodesIn: vi.fn() }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: audit, getRequestMeta: () => ({}) }));

import router from '../fdaReference.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (path: string, method: 'get' | 'post' = 'get') =>
  (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!.stack.at(-1)!.handle;

function post(path: string, body: unknown, isPlatformAdmin = true) {
  const res = {
    statusCode: 200, body: undefined as unknown, ended: false,
    status(code: number) { this.statusCode = code; return this; },
    set() { return this; },
    json(b: unknown) { this.body = b; return this; },
    end() { this.ended = true; return this; },
  };
  return Promise.resolve(handler(path, 'post')({ body, user: { id: 'u1', orgId: 'o1', isPlatformAdmin }, headers: {} }, res, vi.fn())).then(() => res);
}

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

describe('GET /fda/product-codes/:code', () => {
  const read = (code: string) => {
    const res = {
      statusCode: 200, body: undefined as unknown,
      status(c: number) { this.statusCode = c; return this; },
      set() { return this; },
      json(b: unknown) { this.body = b; return this; },
    };
    handler('/product-codes/:code')({ params: { code }, user: { id: 'u1', orgId: 'o1' } }, res, vi.fn());
    return res;
  };

  it("names the code and gives the letters FDA allows, before they are chosen too", () => {
    expect(read('16aee45').body).toMatchObject({ code: '16AEE45', detail: { listed: true, subclassName: 'Metal' } });
    expect(read('16A--45').body).toMatchObject({ detail: { listed: false, subclassName: null } });
  });

  it('says when FDA does not list the product, and refuses what is no code', () => {
    expect(read('16AEE00').body).toMatchObject({ detail: null });
    expect(read('tuna').statusCode).toBe(400);
  });
});

describe('POST /fda/product-code-suggestions (staff only)', () => {
  const RESULT = {
    status: 'suggested', chips: [{ code: '16A--04', description: 'Bass', evidence: ['SEABASS'], confidence: 'high' }], questions: [],
    intendedUse: null, model: 'm', verifyModel: 'v', version: 'fda-suggest-1', candidates: ['16A--04', '16A--99'],
  };
  beforeEach(() => {
    env.FDA_SUGGEST = 'staff';
    suggest.mockResolvedValue(RESULT);
  });

  it('does not exist for users outside the rollout', async () => {
    expect((await post('/product-code-suggestions', { description: 'SEABASS', program: 'FOO' }, false)).statusCode).toBe(404);
    env.FDA_SUGGEST = 'off';
    expect((await post('/product-code-suggestions', { description: 'SEABASS', program: 'FOO' })).statusCode).toBe(404);
    expect(suggest).not.toHaveBeenCalled();
  });

  it('returns the chips without the candidate list, and logs what was shown', async () => {
    const res = await post('/product-code-suggestions', { description: 'SEABASS', program: 'FOO' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toHaveProperty('candidates');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      orgId: 'o1', action: 'fda.suggestion.shown',
      newValue: expect.objectContaining({ chips: [{ code: '16A--04', confidence: 'high' }], model: 'm', version: 'fda-suggest-1' }),
    }));
  });

  it('refuses a malformed line', async () => {
    expect((await post('/product-code-suggestions', { description: 'x', program: 'FOO' })).statusCode).toBe(400);
  });

  it('logs a pick as accepted and anything else as rejected', async () => {
    const shown = { shown: ['16A--04'], model: 'm', version: 'fda-suggest-1' };
    expect((await post('/product-code-suggestions/choice', { ...shown, chosen: '16A--04' })).body).toEqual({ ok: true });
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'fda.suggestion.accepted', newValue: expect.objectContaining({ chosen: '16A--04', source: 'ai' }) }));
    await post('/product-code-suggestions/choice', { ...shown, chosen: '16A--99' });
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'fda.suggestion.rejected' }));
  });
});
