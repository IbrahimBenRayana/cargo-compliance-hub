/** The HTS lines each manufacturer made survive every way an ISF is written. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, native, gateway, config } = vi.hoisted(() => ({
  prisma: {
    filing: {
      findFirst: vi.fn(), update: vi.fn(async (a: { data: object }) => a.data), updateMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(async (a: { data: Record<string, unknown> }) => ({ id: 'f1', ...a.data })),
    },
    filingTemplate: { findFirst: vi.fn(), create: vi.fn(async (a: { data: Record<string, unknown> }) => ({ id: 't1', ...a.data })) },
    $queryRaw: vi.fn(async () => []),
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  native: { transmitIsfNative: vi.fn(async () => ({ httpStatus: 202, body: {} })) },
  gateway: { abiGateway: { createDocument: vi.fn() } },
  config: { loadOrgCbpConfig: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../services/compliance/scoreSnapshot.js', () => ({ recordScoreSnapshot: vi.fn(), triggerForStatus: vi.fn() }));
vi.mock('../../services/cbp/nativeIsf.js', () => native);
vi.mock('../../services/abi/gateway.js', () => gateway);
vi.mock('../../services/cbp/filerIdentity.js', async (original) => ({ ...(await original<object>()), ...config }));

import filings from '../filings.js';
import templates from '../templates.js';
import publicApi from '../publicApi.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const handler = (router: unknown, method: string, path: string) =>
  (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!.stack.at(-1)!.handle;
const res = () => ({ statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json: vi.fn() });
const call = async (router: unknown, method: string, path: string, body: unknown) => {
  const r = res();
  await handler(router, method, path)({ user: { id: 'u1', orgId: 'o1' }, apiContext: { orgId: 'o1', actorUserId: 'u1' }, headers: {}, params: { id: 'f1' }, body }, r, vi.fn());
  return r;
};

const LAPTOP = { htsCode: '847130', countryOfOrigin: 'CN' };
const SHIRT = { htsCode: '610910', countryOfOrigin: 'BD' };
const MAKERS = [{ name: 'Laptop Maker', items: [LAPTOP] }, { name: 'Shirt Maker', items: [SHIRT] }];
const LINES = [LAPTOP, SHIRT];
const row = { id: 'f1', orgId: 'o1', filingType: 'ISF-10', status: 'draft', manufacturer: MAKERS, commodities: LINES };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.filing.findFirst.mockResolvedValue(row);
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  config.loadOrgCbpConfig.mockResolvedValue({ gateway: 'NATIVE' });
});

describe("a manufacturer's HTS lines", () => {
  it.each([['the app', filings, '/'], ['the public API', publicApi, '/shipments']])('are saved with a new draft from %s', async (_w, router, path) => {
    expect((await call(router, 'post', path, { manufacturer: MAKERS, commodities: LINES })).statusCode).toBe(201);
    expect(prisma.filing.create.mock.calls[0][0].data.manufacturer).toEqual(MAKERS);
  });

  it('are saved with a changed draft', async () => {
    await call(filings, 'patch', '/:id', { manufacturer: MAKERS });
    expect((prisma.filing.updateMany.mock.calls[0] as unknown as [{ data: unknown }])[0].data).toMatchObject({ manufacturer: MAKERS });
  });

  it('are saved on every house bill, shared or its own', async () => {
    await call(filings, 'post', '/consolidation', { masterBol: 'MB1', houseBills: ['HB1', 'HB2'], manufacturer: MAKERS, commodities: LINES, perHbl: [{}, { manufacturer: MAKERS.slice(0, 1) }] });
    expect(prisma.filing.create.mock.calls.map((c) => c[0].data.manufacturer)).toEqual([MAKERS, MAKERS.slice(0, 1)]);
  });

  it('go out with an amendment', async () => {
    prisma.filing.findFirst.mockResolvedValue({ ...row, status: 'accepted', cbpState: 'ON_FILE', pendingAction: null });
    await call(filings, 'post', '/:id/amend', { manufacturer: MAKERS });
    expect(native.transmitIsfNative).toHaveBeenCalledWith(expect.objectContaining({ edits: { manufacturer: MAKERS } }));
  });

  it('go into a template, and out of it', async () => {
    await call(filings, 'post', '/:id/save-template', { name: 'Lane' });
    const { templateData } = prisma.filingTemplate.create.mock.calls[0][0].data as { templateData: { manufacturer: unknown } };
    expect(templateData.manufacturer).toEqual(MAKERS);
    prisma.filingTemplate.findFirst.mockResolvedValue({ id: 't1', orgId: 'o1', name: 'Lane', filingType: 'ISF-10', templateData });
    await call(templates, 'post', '/:id/apply', {});
    expect(prisma.filing.create.mock.calls[0][0].data.manufacturer).toEqual(MAKERS);
  });

  it('stop an amendment on the older connection when nobody says who made a line', async () => {
    config.loadOrgCbpConfig.mockResolvedValue({ gateway: 'CC' });
    prisma.filing.findFirst.mockResolvedValue({ ...row, status: 'accepted', ccFilingId: 'c1' });
    const r = await call(filings, 'post', '/:id/amend', { manufacturer: [{ name: 'Laptop Maker' }, { name: 'Shirt Maker' }] });
    expect(r.statusCode).toBe(400);
    expect(prisma.filing.update).not.toHaveBeenCalled();
    expect(gateway.abiGateway.createDocument).not.toHaveBeenCalled();
  });
});
