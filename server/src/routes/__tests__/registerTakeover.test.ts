/**
 * Registering with an invitation may reuse an existing user row (an abandoned
 * signup, or a teammate who was removed and invited again). It must never take
 * an account away from a different company: an admin can hold the link of an
 * invitation they created, so a valid token does not prove inbox control.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => {
  const p = {
    orgInvitation: { findUnique: vi.fn(), delete: vi.fn(), update: vi.fn() },
    organization: { findUnique: vi.fn(), create: vi.fn() },
    user: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
    passwordSetupToken: { updateMany: vi.fn(), count: vi.fn() },
    filingApprover: { findMany: async () => [] },
    auditLog: { create: vi.fn() },
    $queryRaw: async () => [{ scope: 'OFF', emergencySend: false }],
    $transaction: vi.fn(),
  };
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p));
  return { prisma: p };
});
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../services/email.js', () => ({
  sendWelcomeEmail: vi.fn(async () => true), sendVerificationCodeEmail: vi.fn(async () => true), sendPasswordResetEmail: vi.fn(async () => true),
}));
vi.mock('../../services/notifications.js', () => ({ notify: vi.fn(async () => undefined) }));
vi.mock('../../services/emailVerification.js', () => ({
  requestVerificationCode: vi.fn(async () => ({ code: '123456', expiresAt: new Date() })), confirmVerificationCode: vi.fn(),
  getResendState: vi.fn(), VERIFICATION_CONSTANTS: {},
}));

import router from '../auth.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (...a: unknown[]) => unknown }[] } }
const register = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/register')!.route!.stack.at(-1)!.handle;

const EMAIL = 'jane@example.com';
const INVITE = {
  id: 'inv1', orgId: 'org-inviter', email: EMAIL, role: 'operator', status: 'pending', expiresAt: new Date(Date.now() + 86_400_000),
  organization: { id: 'org-inviter', name: 'Inviter Co', onboardingCompleted: true },
};
const ROW = { id: 'u1', orgId: 'org-other', email: EMAIL, role: 'owner', emailVerified: false, isActive: true, isPlatformAdmin: false };
/** An org someone signed up for on their own and left: one user, no plan, no filings, not set up. */
const ABANDONED = { onboardingCompleted: false, subscription: null, _count: { users: 1, filings: 0, abiDocuments: 0 } };

async function post(body: object = {}) {
  const res = {
    statusCode: 200, body: undefined as Record<string, unknown> | undefined, cookie: vi.fn(),
    status(c: number) { this.statusCode = c; return this; }, json(b: Record<string, unknown>) { this.body = b; return this; },
  };
  await register({ body: { email: EMAIL, password: 'a-long-password', firstName: 'Jane', lastName: 'Doe', inviteToken: 'tok', ...body }, headers: {}, ip: '', get: () => '' }, res, vi.fn());
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.orgInvitation.findUnique.mockResolvedValue(INVITE);
  prisma.user.findFirst.mockResolvedValue(null);
  prisma.user.update.mockImplementation(async ({ data }: { data: object }) => ({ ...ROW, ...data }));
  prisma.user.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'new', isPlatformAdmin: false, ...data }));
  prisma.passwordSetupToken.count.mockResolvedValue(0);
  prisma.passwordSetupToken.updateMany.mockResolvedValue({ count: 0 });
  prisma.organization.findUnique.mockResolvedValue(ABANDONED);
});

function expectRefused(res: Awaited<ReturnType<typeof post>>) {
  expect(res.statusCode).toBe(400);
  expect(res.body).toMatchObject({ code: 'registration_unavailable' });
  expect(res.cookie).not.toHaveBeenCalled();
  expect(prisma.user.update).not.toHaveBeenCalled();
  expect(prisma.user.create).not.toHaveBeenCalled();
  expect(prisma.orgInvitation.delete).not.toHaveBeenCalled();
}

describe('POST /auth/register with an invitation', () => {
  it('creates a new user when the email is free', async () => {
    const res = await post();
    expect(res.statusCode).toBe(201);
    expect(prisma.user.create).toHaveBeenCalled();
  });

  describe('an account that belongs to a different company', () => {
    it('refuses a provisioned owner who has not set a password yet', async () => {
      prisma.user.findFirst.mockResolvedValue(ROW);
      prisma.organization.findUnique.mockResolvedValue({ ...ABANDONED, subscription: { id: 's1' } });
      prisma.passwordSetupToken.count.mockResolvedValue(1);
      expectRefused(await post());
    });

    it('refuses when a setup link was ever issued, even with no plan', async () => {
      prisma.user.findFirst.mockResolvedValue(ROW);
      prisma.passwordSetupToken.count.mockResolvedValue(1);
      expectRefused(await post());
    });

    it('refuses an unverified teammate of another company', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...ROW, role: 'operator' });
      prisma.organization.findUnique.mockResolvedValue({ ...ABANDONED, _count: { users: 3, filings: 0, abiDocuments: 0 } });
      expectRefused(await post());
    });

    it('refuses a deactivated member of another company', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...ROW, emailVerified: true, isActive: false });
      expectRefused(await post());
    });

    it('answers the same for unverified, deactivated and active accounts, so the state is not revealed', async () => {
      const bodies = [];
      for (const state of [{ role: 'operator' }, { emailVerified: true, isActive: false }, { emailVerified: true }]) {
        prisma.user.findFirst.mockResolvedValue({ ...ROW, ...state });
        bodies.push((await post()).body);
      }
      expect(bodies[1]).toEqual(bodies[0]);
      expect(bodies[2]).toEqual(bodies[0]);
    });
  });

  it('still takes over a signup its own creator abandoned: alone in an empty company nobody provisioned', async () => {
    prisma.user.findFirst.mockResolvedValue(ROW);
    const res = await post();
    expect(res.statusCode).toBe(201);
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'u1' }, data: expect.objectContaining({ orgId: 'org-inviter', role: 'operator', isActive: true }),
    }));
  });

  describe('the same company', () => {
    it.each([
      ['a teammate who registered but never verified', { emailVerified: false }],
      ['a removed teammate who was invited again', { emailVerified: true, isActive: false }],
    ])('takes over %s', async (_name, state) => {
      prisma.user.findFirst.mockResolvedValue({ ...ROW, orgId: 'org-inviter', role: 'operator', ...state });
      const res = await post();
      expect(res.statusCode).toBe(201);
      expect(prisma.user.update).toHaveBeenCalled();
    });

    it('burns older password links and drops staff rights on the reused row', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...ROW, orgId: 'org-inviter', isActive: false, isPlatformAdmin: true });
      await post();
      expect(prisma.passwordSetupToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'u1', consumedAt: null }, data: { consumedAt: expect.any(Date) } });
      expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({ isPlatformAdmin: false, mfaEnabled: false });
    });

    it('refuses an active, verified member', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...ROW, orgId: 'org-inviter', emailVerified: true });
      expectRefused(await post());
    });
  });

  it('gives a generic answer without an invitation', async () => {
    prisma.user.findFirst.mockResolvedValue(ROW);
    const res = await post({ inviteToken: undefined });
    expect(res.statusCode).toBe(403);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });
});
