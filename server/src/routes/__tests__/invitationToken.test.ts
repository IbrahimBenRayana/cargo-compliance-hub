/** The invitation token is a credential: only an owner or admin asking for the link gets it. */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, email } = vi.hoisted(() => ({
  prisma: {
    auditLog: { create: vi.fn() },
    $transaction: async (work: (tx: unknown) => unknown): Promise<unknown> => work(prisma),
    orgInvitation: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    user: { findFirst: vi.fn() },
    organization: { findUnique: vi.fn() },
  },
  email: { sendInvitationEmail: vi.fn(async () => true) },
})) as unknown as { prisma: Record<string, Record<string, ReturnType<typeof vi.fn>>>; email: { sendInvitationEmail: ReturnType<typeof vi.fn> } };
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../services/auditLog.js', () => ({ writeAuditLog: vi.fn(), getRequestMeta: () => ({}) }));
vi.mock('../../services/email.js', () => email);

import router from '../organization.js';

type Handler = (req: unknown, res: unknown, next: () => void) => unknown;
interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handler }[] } }

/** Runs the route's own middleware (role gate) and handler. */
async function call(method: string, path: string, role: string, extra: object = {}) {
  const route = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])?.route;
  if (!route) throw new Error(`no route ${method} ${path}`);
  const res = {
    statusCode: 200, body: undefined as unknown,
    status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; },
  };
  const req = { params: {}, body: {}, headers: {}, ip: '', user: { id: 'u1', orgId: 'o1', role }, ...extra };
  for (const { handle } of route.stack) {
    let next = false;
    await handle(req, res, () => { next = true; });
    if (!next) break;
  }
  return res;
}

const PENDING = {
  id: 'i1', orgId: 'o1', email: 'jane@example.com', role: 'admin', token: 'SECRET-TOKEN', status: 'pending',
  expiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), acceptedAt: null,
  invitedBy: { firstName: 'A', lastName: 'B', email: 'a@example.com' }, organization: { name: 'Org' },
};

beforeEach(() => {
  vi.clearAllMocks();
  // Like Prisma: only the selected columns come back; without a select, all of them.
  prisma.orgInvitation.findMany.mockImplementation(async ({ select }: { select?: Record<string, unknown> }) => [
    select ? Object.fromEntries(Object.entries(PENDING).filter(([k]) => select[k])) : PENDING,
  ]);
  prisma.orgInvitation.findFirst.mockResolvedValue(null);
  prisma.orgInvitation.create.mockResolvedValue(PENDING);
  prisma.user.findFirst.mockResolvedValue(null);
  prisma.organization.findUnique.mockResolvedValue({ maxUsers: 10, _count: { users: 1 } });
});

describe('invitation token', () => {
  it.each(['viewer', 'operator', 'admin', 'owner'])('is not in the list a %s gets', async (role) => {
    const res = await call('get', '/invitations', role);
    expect(JSON.stringify(res.body)).not.toMatch(/SECRET-TOKEN|"token"/);
    expect((res.body as { data: object[] }).data[0]).toMatchObject({ id: 'i1', email: 'jane@example.com', status: 'pending', invitedBy: { email: 'a@example.com' } });
  });

  it('is emailed, not returned, when an invitation is created', async () => {
    const res = await call('post', '/invitations', 'admin', { body: { email: 'jane@example.com', role: 'viewer' } });
    expect(res.statusCode).toBe(201);
    const token = prisma.orgInvitation.create.mock.calls[0][0].data.token;
    expect(JSON.stringify(res.body)).not.toContain(token);
    expect(res.body).not.toHaveProperty('inviteLink');
    expect(email.sendInvitationEmail).toHaveBeenCalledWith(expect.objectContaining({ inviteToken: token }));
  });
});

describe('POST /organization/invitations/:id/link', () => {
  const link = (role: string) => call('post', '/invitations/:id/link', role, { params: { id: 'i1' } });

  it.each(['owner', 'admin'])('gives the %s the link of an open invitation of their own org, and records it', async (role) => {
    prisma.orgInvitation.findFirst.mockResolvedValue(PENDING);
    const res = await link(role);
    expect(res.body).toEqual({ inviteLink: '/register?invite=SECRET-TOKEN' });
    expect(prisma.orgInvitation.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'i1', orgId: 'o1', status: 'pending', expiresAt: { gt: expect.any(Date) } },
    }));
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).toContain('invitation.link_copied');
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain('SECRET-TOKEN');
  });

  it.each(['operator', 'viewer'])('refuses the %s', async (role) => {
    const res = await link(role);
    expect(res.statusCode).toBe(403);
    expect(prisma.orgInvitation.findFirst).not.toHaveBeenCalled();
  });

  it('404s for a used, expired or foreign invitation', async () => {
    expect((await link('owner')).statusCode).toBe(404);
  });
});
