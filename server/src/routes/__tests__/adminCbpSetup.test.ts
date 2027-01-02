/**
 * /admin CBP setup: who may be given which filer code, the entry number block
 * staff add for a client, and whether the setup email really went out.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, env, email } = vi.hoisted(() => ({
  prisma: {
    organization: { findUnique: vi.fn(), create: vi.fn() },
    orgCbpConfig: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    entryNumberBlock: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    user: { findUnique: vi.fn(), create: vi.fn() },
    subscription: { create: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  env: { ABI_TRANSPORT: 'mock', CBP_ENVIRONMENT: 'NONE', EMAIL_USER: 'u', EMAIL_PASS: 'p' } as Record<string, unknown>,
  email: { sendAccountSetupEmail: vi.fn() },
}));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/env.js', async (original) => ({ env: { ...(await original<{ env: object }>()).env, ...env } }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../services/email.js', async (original) => ({ ...(await original<object>()), ...email }));
vi.mock('../../services/passwordSetup.js', () => ({ issuePasswordSetupToken: vi.fn(async () => ({ token: 't', expiresInDays: 7 })) }));

import router from '../admin.js';
import { env as liveEnv } from '../../config/env.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
async function call(method: string, path: string, body: object = {}) {
  const route = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])?.route;
  if (!route) throw new Error(`no route ${method} ${path}`);
  const res = { statusCode: 200, body: undefined as Record<string, unknown> | undefined, status(c: number) { this.statusCode = c; return this; }, json(b: Record<string, unknown>) { this.body = b; return this; } };
  await route.stack.at(-1)!.handle({ params: { id: 'o1' }, body, user: { id: 'staff', orgId: 'staff-org', email: 's@example.com' }, headers: {}, ip: '' }, res, vi.fn());
  return res;
}
const connect = (ABI_TRANSPORT: string, CBP_ENVIRONMENT: string) => Object.assign(liveEnv, { ABI_TRANSPORT, CBP_ENVIRONMENT });

beforeEach(() => {
  vi.clearAllMocks();
  connect('mock', 'NONE');
  prisma.$transaction.mockImplementation(async (work: (tx: unknown) => unknown) => work(prisma));
  Object.assign(liveEnv, { EMAIL_USER: 'u', EMAIL_PASS: 'p' });
  prisma.organization.findUnique.mockResolvedValue({ id: 'o1' });
  prisma.orgCbpConfig.findFirst.mockResolvedValue(null);
  prisma.orgCbpConfig.findUnique.mockResolvedValue(null);
  prisma.orgCbpConfig.upsert.mockImplementation(async ({ update }: { update: object }) => ({ orgId: 'o1', ...update }));
  prisma.entryNumberBlock.findFirst.mockResolvedValue(null);
});

describe('filer code S7P on a client org', () => {
  const save = () => call('put', '/organizations/:id/cbp', { filerCode: 's7p' });

  it.each([['mqipt', 'CERT'], ['mqipt', 'PROD'], ['mqipt', 'NONE'], ['mock', 'NONE'], ['mock', 'CERT']])('is refused on %s / %s', async (transport, environment) => {
    connect(transport, environment);
    const res = await save();
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.body)).toContain('cannot be assigned to a client');
    expect(prisma.orgCbpConfig.upsert).not.toHaveBeenCalled();
  });
});

describe('the in-bond approval', () => {
  const save = (body: object) => call('put', '/organizations/:id/cbp', body);
  const saved = () => prisma.orgCbpConfig.upsert.mock.calls.at(-1)![0].update;

  it('is saved and cleared on its own, and left alone when absent', async () => {
    expect((await save({ inbondApprovedAt: '2027-01-02' })).statusCode).toBe(200);
    expect(saved()).toMatchObject({ inbondApprovedAt: new Date('2027-01-02') });
    expect(saved()).not.toHaveProperty('serviceCenterApprovedAt');
    await save({ inbondApprovedAt: null });
    expect(saved()).toMatchObject({ inbondApprovedAt: null });
    await save({ serviceCenterApprovedAt: '2027-01-02' });
    expect(saved()).not.toHaveProperty('inbondApprovedAt');
  });

  it("is in the company's history", async () => {
    await save({ inbondApprovedAt: '2027-01-02' });
    expect(JSON.stringify(prisma.auditLog.create.mock.calls[0][0].data)).toContain('"field":"inbondApprovedAt"');
  });

  it('refuses something that is not a date', async () => {
    expect((await save({ inbondApprovedAt: 'soon' })).statusCode).toBe(400);
  });
});

describe('POST /admin/organizations/:id/entry-blocks', () => {
  const RANGE = { filerCode: 'ABC', rangeStart: 1000, rangeEnd: 1999 };
  const add = (body: object = RANGE) => call('post', '/organizations/:id/entry-blocks', body);

  beforeEach(() => {
    prisma.orgCbpConfig.findUnique.mockResolvedValue({ filerCode: 'ABC', gateway: 'NATIVE', isfFilerModeDefault: 'SIGMA', serviceCenterApprovedAt: null });
    prisma.entryNumberBlock.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'b1', active: true, createdAt: new Date(), ...data }));
  });

  it("adds the block to the client's org, under its filer code, and records who did it", async () => {
    const res = await add();
    expect(res.statusCode).toBe(201);
    expect(prisma.entryNumberBlock.create.mock.calls[0][0].data).toMatchObject({ orgId: 'o1', filerCode: 'ABC', rangeStart: 1000, rangeEnd: 1999, nextSequence: 1000 });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({ orgId: 'o1', userId: 'staff', via: 'STAFF', action: 'entry_block.create' });
  });

  it('refuses a range that overlaps any block of that filer code, in any org', async () => {
    prisma.entryNumberBlock.findFirst.mockResolvedValue({ id: 'b0', rangeStart: 1500, rangeEnd: 2500 });
    expect((await add()).statusCode).toBe(409);
    expect(prisma.entryNumberBlock.findFirst.mock.calls[0][0].where).toEqual({ filerCode: 'ABC', rangeStart: { lte: 1999 }, rangeEnd: { gte: 1000 } });
    expect(prisma.entryNumberBlock.create).not.toHaveBeenCalled();
  });

  it('refuses a client without a filer code, another code, and a backwards range', async () => {
    expect((await add({ ...RANGE, filerCode: 'XYZ' })).statusCode).toBe(422);
    expect((await add({ rangeStart: 5, rangeEnd: 1 })).statusCode).toBe(400);
    prisma.orgCbpConfig.findUnique.mockResolvedValue(null);
    expect((await add()).statusCode).toBe(409);
    expect(prisma.entryNumberBlock.create).not.toHaveBeenCalled();
  });

  it("lists the client's blocks", async () => {
    prisma.entryNumberBlock.findMany.mockResolvedValue([{ id: 'b1', filerCode: 'ABC', rangeStart: 1, rangeEnd: 10, nextSequence: 3, active: true, label: null, createdAt: new Date() }]);
    const res = await call('get', '/organizations/:id/entry-blocks');
    expect(prisma.entryNumberBlock.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: 'o1' } }));
    expect((res.body as { data: object[] }).data[0]).toMatchObject({ used: 2, remaining: 8 });
  });
});

describe('the setup email', () => {
  const BODY = { companyName: 'Acme', ownerEmail: 'jane@example.com', ownerFirstName: 'Jane', ownerLastName: 'Doe', planId: 'enterprise' };
  const provision = () => call('post', '/organizations', BODY);

  beforeEach(() => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockResolvedValue({ org: { id: 'o1', name: 'Acme', iorNumber: null }, owner: { id: 'u1', email: BODY.ownerEmail, firstName: 'Jane' } });
  });

  it('is reported sent when it went out', async () => {
    email.sendAccountSetupEmail.mockResolvedValue(true);
    expect((await provision()).body).toMatchObject({ setupEmailSent: true });
  });

  it.each([
    ['the mail server refuses it', () => email.sendAccountSetupEmail.mockResolvedValue(false)],
    ['sending throws', () => email.sendAccountSetupEmail.mockRejectedValue(new Error('down'))],
    ['no mail account is configured', () => { email.sendAccountSetupEmail.mockResolvedValue(true); Object.assign(liveEnv, { EMAIL_USER: '' }); }],
  ])('is reported not sent when %s, and the account still exists', async (_name, arrange) => {
    arrange();
    const res = await provision();
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ setupEmailSent: false });
  });

  it('resend answers with an error, not success, when it fails', async () => {
    prisma.organization.findUnique.mockResolvedValue({ id: 'o1', name: 'Acme', users: [{ id: 'u1', email: BODY.ownerEmail, firstName: 'Jane' }], subscription: null });
    email.sendAccountSetupEmail.mockResolvedValue(false);
    const res = await call('post', '/organizations/:id/resend-setup');
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toHaveProperty('success');
    email.sendAccountSetupEmail.mockResolvedValue(true);
    expect((await call('post', '/organizations/:id/resend-setup')).body).toEqual({ success: true, sentTo: BODY.ownerEmail });
  });
});
