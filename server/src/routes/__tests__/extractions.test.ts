/**
 * Document extraction routes over real HTTP: the flag, who may see what, and
 * what is refused. The stored side is stubbed here (see store.test.ts).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  dir: '',
  submitExtraction: vi.fn(), getExtraction: vi.fn(), recordDecisions: vi.fn(), deleteExtraction: vi.fn(), listExtractions: vi.fn(),
}));
const ai = vi.hoisted(() => ({ configured: true }));
const filings = vi.hoisted(() => ({ rows: [] as Array<{ id: string; orgId: string }> }));

vi.mock('../../services/docExtraction/store.js', () => ({
  ...store,
  uploadsDir: () => store.dir,
  pageImagePath: (extractionId: string, documentId: string, page: number) => path.join(store.dir, 'extractions', extractionId, `${documentId}-${page}.png`),
}));
vi.mock('../../services/docExtraction/limits.js', async (original) => ({
  ...(await original<typeof import('../../services/docExtraction/limits.js')>()),
  usageFor: async () => ({ user: { used: 1, limit: 20, period: 'day', resetsAt: 'x' }, organization: { used: 1, limit: 100, period: 'month', resetsAt: 'x' } }),
}));
vi.mock('../../services/ai.js', () => ({ isConfigured: () => ai.configured }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../config/database.js', () => ({
  prisma: { filing: { findFirst: async ({ where }: any) => filings.rows.find((f) => f.id === where.id && f.orgId === where.orgId) ?? null } },
}));
// The session: whoever the test says is signed in.
vi.mock('../../middleware/auth.js', () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const who = req.headers['x-test-user'];
    if (!who) return res.status(401).json({ error: 'Unauthorized' });
    req.user = JSON.parse(who as string);
    next();
  },
}));

import { env } from '../../config/env.js';
import { DocLimitError } from '../../services/docExtraction/limits.js';
import router from '../extractions.js';

const ID = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const FILING = '33333333-3333-4333-8333-333333333333';
const ADMIN = { id: 'user-admin', email: 'a@x.test', orgId: 'org-a', role: 'owner', isPlatformAdmin: true };
const MEMBER = { id: 'user-1', email: 'm@x.test', orgId: 'org-a', role: 'member', isPlatformAdmin: false };

let base: string;
let server: ReturnType<express.Express['listen']>;

const call = (method: string, url: string, user: object | null, body?: BodyInit, headers: Record<string, string> = {}) =>
  fetch(`${base}${url}`, { method, body, headers: { ...(user ? { 'x-test-user': JSON.stringify(user) } : {}), ...headers } });
const json = (method: string, url: string, user: object | null, body: unknown) =>
  call(method, url, user, JSON.stringify(body), { 'content-type': 'application/json' });

function form(files: Array<{ name: string; type: string; content?: string }>, fields: Record<string, string> = { filingType: 'ISF-10' }) {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  for (const f of files) data.append('files', new Blob([f.content ?? '%PDF-1.7 test'], { type: f.type }), f.name);
  return data;
}
const pdf = (name = 'bill.pdf') => ({ name, type: 'application/pdf' });
const stored = (over: Record<string, unknown> = {}) => ({
  id: ID, status: 'ready', failure: null, filingType: 'ISF-10', filingId: null, appliedAt: null, pipelineVersion: '1',
  result: { fields: [{ path: 'houseBol', state: 'filled', value: 'TOC17336569', candidates: [] }], notices: {}, missing: [], crossChecks: [] },
  documents: [{ id: DOC, fileName: 'bill.pdf', pages: 2, detectedType: 'bill_of_lading_house', storagePath: 'secret-name.pdf', sha256: 'abc', filingDocumentId: null }],
  ...over,
});
const uploadsLeft = () => readdirSync(store.dir).filter((f) => f !== 'extractions');

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/extractions', router);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/extractions`;
});
afterAll(() => {
  server.close();
});

beforeEach(() => {
  store.dir = mkdtempSync(path.join(tmpdir(), 'extraction-routes-'));
  for (const fn of [store.submitExtraction, store.getExtraction, store.recordDecisions, store.deleteExtraction, store.listExtractions]) fn.mockReset();
  store.listExtractions.mockResolvedValue([]);
  store.submitExtraction.mockResolvedValue(stored({ status: 'queued' }));
  store.getExtraction.mockResolvedValue(stored());
  store.recordDecisions.mockResolvedValue(stored({ filingId: FILING }));
  store.deleteExtraction.mockResolvedValue('deleted');
  ai.configured = true;
  filings.rows = [{ id: FILING, orgId: 'org-a' }];
  (env as { DOC_EXTRACTION: string }).DOC_EXTRACTION = 'all';
  return () => rmSync(store.dir, { recursive: true, force: true });
});

describe('the DOC_EXTRACTION flag', () => {
  const everyRoute = async (user: object) => Promise.all([
    call('POST', '', user, form([pdf()])), call('GET', `/${ID}`, user), call('GET', `/${ID}/documents/${DOC}/pages/1`, user),
    json('POST', `/${ID}/decisions`, user, { decisions: [] }), call('DELETE', `/${ID}`, user),
  ]);

  it('off: every route answers 404, for a platform admin too, and nothing is touched', async () => {
    (env as { DOC_EXTRACTION: string }).DOC_EXTRACTION = 'off';
    expect((await everyRoute(ADMIN)).map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    for (const fn of [store.submitExtraction, store.getExtraction, store.recordDecisions, store.deleteExtraction]) expect(fn).not.toHaveBeenCalled();
    expect(uploadsLeft()).toEqual([]);
  });

  it('staff: platform admins get through, everyone else gets 404', async () => {
    (env as { DOC_EXTRACTION: string }).DOC_EXTRACTION = 'staff';
    expect((await everyRoute(MEMBER)).map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    expect((await call('GET', `/${ID}`, ADMIN)).status).toBe(200);
  });

  it('all: any signed-in user gets through, and nobody else', async () => {
    expect((await call('GET', `/${ID}`, MEMBER)).status).toBe(200);
    expect((await call('GET', `/${ID}`, null)).status).toBe(401);
  });
});

describe('POST /: starting an extraction', () => {
  it('stores the files under random names and starts reading for the caller\'s organization', async () => {
    const res = await call('POST', '', MEMBER, form([pdf('Bill of Lading.pdf'), { name: 'scan.JPG', type: 'image/jpeg' }], { filingType: 'ISF-5' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id: ID, status: 'queued' });
    const input = store.submitExtraction.mock.calls[0][0];
    expect(input).toMatchObject({ orgId: 'org-a', userId: 'user-1', filingType: 'ISF-5', filingId: undefined });
    expect(input.files.map((f: any) => [f.originalName, f.mime])).toEqual([['Bill of Lading.pdf', 'application/pdf'], ['scan.JPG', 'image/jpeg']]);
    expect(input.files[0].storedName).toMatch(/^[0-9a-f]{32}\.pdf$/);
    expect(input.files[1].storedName).toMatch(/^[0-9a-f]{32}\.jpg$/);
    expect(existsSync(path.join(store.dir, input.files[0].storedName))).toBe(true);
  });

  it('never lets the uploaded file name choose the stored name or its extension', async () => {
    await call('POST', '', MEMBER, form([{ name: '../../etc/passwd.sh', type: 'application/pdf' }]));
    expect(store.submitExtraction.mock.calls[0][0].files[0].storedName).toMatch(/^[0-9a-f]{32}$/);
  });

  it('refuses a file type it cannot read', async () => {
    const res = await call('POST', '', MEMBER, form([pdf(), { name: 'sheet.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }]));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('PDF, JPEG, PNG and WebP');
    expect(store.submitExtraction).not.toHaveBeenCalled();
  });

  it('refuses more than six files', async () => {
    const res = await call('POST', '', MEMBER, form(Array.from({ length: 7 }, (_, i) => pdf(`doc-${i}.pdf`))));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('6 documents');
    expect(store.submitExtraction).not.toHaveBeenCalled();
  });

  it('refuses an upload with no files or no filing type, and keeps nothing', async () => {
    expect((await call('POST', '', MEMBER, form([]))).status).toBe(400);
    expect((await call('POST', '', MEMBER, form([pdf()], { filingType: 'ENTRY' }))).status).toBe(400);
    expect(store.submitExtraction).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(uploadsLeft()).toEqual([]));
  });

  it('answers 503 and keeps nothing when AI is not configured', async () => {
    ai.configured = false;
    const res = await call('POST', '', MEMBER, form([pdf()]));
    expect(res.status).toBe(503);
    expect(store.submitExtraction).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(uploadsLeft()).toEqual([]));
  });

  it('refuses to start from a filing that is not the caller\'s', async () => {
    filings.rows = [{ id: FILING, orgId: 'org-b' }];
    const res = await call('POST', '', MEMBER, form([pdf()], { filingType: 'ISF-10', filingId: FILING }));
    expect(res.status).toBe(404);
    expect(store.submitExtraction).not.toHaveBeenCalled();
  });

  it('answers 429 with the limit that was reached, and keeps nothing', async () => {
    store.submitExtraction.mockRejectedValue(new DocLimitError('You have read 20 sets of documents today.', 'user_daily', new Date('2026-12-01T00:00:00Z')));
    const res = await call('POST', '', MEMBER, form([pdf()]));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'You have read 20 sets of documents today.', scope: 'user_daily', resetsAt: '2026-12-01T00:00:00.000Z' });
    await vi.waitFor(() => expect(uploadsLeft()).toEqual([]));
  });
});

describe('GET /:id', () => {
  it('returns the proposals, without where or how the files are stored', async () => {
    const res = await call('GET', `/${ID}`, MEMBER);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ id: ID, status: 'ready', documents: [{ id: DOC, fileName: 'bill.pdf', pages: 2, type: 'bill_of_lading_house' }] });
    expect(body.fields[0]).toMatchObject({ path: 'houseBol', state: 'filled' });
    expect(body.usage.user).toMatchObject({ used: 1, limit: 20 });
    expect(JSON.stringify(body)).not.toMatch(/secret-name|sha256|storagePath/);
  });

  it('looks only inside the caller\'s organization, and answers 404 when it is not there', async () => {
    store.getExtraction.mockResolvedValue(null);
    const res = await call('GET', `/${ID}`, { ...MEMBER, orgId: 'org-b' });
    expect(res.status).toBe(404);
    expect(store.getExtraction).toHaveBeenCalledWith(ID, 'org-b');
  });

  it('answers 404 to an id that is not an id, without looking', async () => {
    expect((await call('GET', '/not-a-uuid', MEMBER)).status).toBe(404);
    expect(store.getExtraction).not.toHaveBeenCalled();
  });
});

describe('GET /:id/documents/:docId/pages/:n', () => {
  const writePage = (n: number) => {
    mkdirSync(path.join(store.dir, 'extractions', ID), { recursive: true });
    writeFileSync(path.join(store.dir, 'extractions', ID, `${DOC}-${n}.png`), 'png-bytes');
  };

  it('serves the page we rendered, as a PNG that browsers may not reinterpret', async () => {
    writePage(1);
    const res = await call('GET', `/${ID}/documents/${DOC}/pages/1`, MEMBER);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(await res.text()).toBe('png-bytes');
  });

  it('answers 404 for a page out of range, an unknown document, or another organization\'s extraction', async () => {
    writePage(1);
    expect((await call('GET', `/${ID}/documents/${DOC}/pages/3`, MEMBER)).status).toBe(404);
    expect((await call('GET', `/${ID}/documents/${DOC}/pages/0`, MEMBER)).status).toBe(404);
    expect((await call('GET', `/${ID}/documents/${DOC}/pages/1%2F..%2F..%2Fx`, MEMBER)).status).toBe(404);
    expect((await call('GET', `/${ID}/documents/${ID}/pages/1`, MEMBER)).status).toBe(404);
    store.getExtraction.mockResolvedValue(null);
    expect((await call('GET', `/${ID}/documents/${DOC}/pages/1`, MEMBER)).status).toBe(404);
  });
});

describe('POST /:id/decisions', () => {
  const decisions = [{ path: 'houseBol', action: 'accepted' }, { path: 'seller.name', action: 'rejected' }];

  it('records what the user decided, for the caller\'s organization and user', async () => {
    const res = await json('POST', `/${ID}/decisions`, MEMBER, { filingId: FILING, decisions });
    expect(res.status).toBe(200);
    expect((await res.json()).filingId).toBe(FILING);
    expect(store.recordDecisions).toHaveBeenCalledWith(ID, expect.objectContaining({ orgId: 'org-a', userId: 'user-1', via: 'APP' }), { filingId: FILING, decisions });
  });

  it('refuses decisions in the wrong form, including any attempt to send field values', async () => {
    expect((await json('POST', `/${ID}/decisions`, MEMBER, { decisions: [{ path: 'houseBol', action: 'submitted_to_cbp' }] })).status).toBe(400);
    expect((await json('POST', `/${ID}/decisions`, MEMBER, { decisions: 'all' })).status).toBe(400);
    expect((await json('POST', `/${ID}/decisions`, MEMBER, { filingId: 'x', decisions: [] })).status).toBe(400);
    await json('POST', `/${ID}/decisions`, MEMBER, { decisions: [{ path: 'houseBol', action: 'edited', value: 'HACKED' }] });
    expect(store.recordDecisions.mock.calls.at(-1)![2].decisions).toEqual([{ path: 'houseBol', action: 'edited' }]);
  });

  it('answers 404 when the extraction or the filing is not the caller\'s', async () => {
    store.recordDecisions.mockResolvedValue(null);
    expect((await json('POST', `/${ID}/decisions`, MEMBER, { filingId: FILING, decisions })).status).toBe(404);
  });
});

describe('DELETE /:id', () => {
  it('deletes the caller\'s extraction', async () => {
    expect((await call('DELETE', `/${ID}`, MEMBER)).status).toBe(200);
    expect(store.deleteExtraction).toHaveBeenCalledWith(ID, 'org-a');
  });

  it('answers 404 when it is not the caller\'s', async () => {
    store.deleteExtraction.mockResolvedValue('not_found');
    expect((await call('DELETE', `/${ID}`, { ...MEMBER, orgId: 'org-b' })).status).toBe(404);
  });
});

describe('DELETE /:id of a review that belongs to a filing', () => {
  it('answers 409 and says why', async () => {
    store.deleteExtraction.mockResolvedValue('applied');
    const res = await call('DELETE', `/${ID}`, MEMBER);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/filing/);
  });
});

describe('GET /: reviews that can be opened again', () => {
  it('lists the caller\'s unapplied runs as summaries: no values, no storage details', async () => {
    store.listExtractions.mockResolvedValue([stored({ createdAt: new Date('2026-12-01T10:00:00Z') })]);
    const res = await call('GET', '/', MEMBER);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.extractions).toEqual([{
      id: ID, status: 'ready', filingType: 'ISF-10', filingId: null, appliedAt: null, createdAt: '2026-12-01T10:00:00.000Z',
      documents: [{ id: DOC, fileName: 'bill.pdf', pages: 2, type: 'bill_of_lading_house' }],
    }]);
    expect(JSON.stringify(body)).not.toMatch(/secret-name|TOC17336569|sha256/);
    expect(store.listExtractions).toHaveBeenCalledWith({ orgId: 'org-a', userId: 'user-1' }, undefined);
  });

  it('lists a filing\'s runs when asked for one', async () => {
    await call('GET', `/?filingId=${FILING}`, MEMBER);
    expect(store.listExtractions).toHaveBeenCalledWith({ orgId: 'org-a', userId: 'user-1' }, FILING);
  });

  it('refuses a filing id that is not an id, without looking', async () => {
    expect((await call('GET', '/?filingId=1%20OR%201', MEMBER)).status).toBe(400);
    expect(store.listExtractions).not.toHaveBeenCalled();
  });
});

describe('GET /:id of a review that was decided', () => {
  it('returns the decisions, so the form can say where a value came from', async () => {
    store.getExtraction.mockResolvedValue(stored({ decisions: [{ path: 'houseBol', action: 'accepted' }], appliedAt: new Date('2026-12-01T10:00:00Z'), filingId: FILING }));
    const body = await (await call('GET', `/${ID}`, MEMBER)).json();
    expect(body.decisions).toEqual([{ path: 'houseBol', action: 'accepted' }]);
    expect(body.appliedAt).toBe('2026-12-01T10:00:00.000Z');
  });
});

describe('what the routes cannot do', () => {
  it('has no route that writes a filing or sends to CBP', () => {
    const routes = (router as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack
      .filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0].toUpperCase()} ${l.route!.path}`).sort();
    expect(routes).toEqual(['DELETE /:id', 'GET /', 'GET /:id', 'GET /:id/documents/:docId/pages/:n', 'POST /', 'POST /:id/decisions']);
  });
});
