/**
 * Organization Management Routes
 * 
 * Team member management, invitations, role changes.
 * Only owners/admins can manage team members.
 */

import { Router, Response } from 'express';
import { z } from 'zod';
import { emailField } from '../schemas/common.js';
import { randomBytes } from 'crypto';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requireRole } from '../middleware/auth.js';
import { getRequestMeta } from '../services/auditLog.js';
import { changesBetween } from '../services/history/changes.js';
import { actorOf, record } from '../services/history/record.js';
import { endMembership, mayBecome, TeamRefusal } from '../services/approvals/team.js';
import { sendInvitationEmail } from '../services/email.js';
import logger from '../config/logger.js';
import { env } from '../config/env.js';
import { loadOrgCbpConfig, resolveIsfFiler, SIGMA_FILER_CODE, SIGMA_PORT_CODE } from '../services/cbp/filerIdentity.js';
import { CTPAT_STATUSES } from '../services/cbp/ctpatRules.js';
import { orgDetailsSchema, orgStatementDetails, setOrgStatementDetails } from '../services/cbp/payer.js';
import { seesRollout } from '../services/rollout.js';

const router = Router();
router.use(authMiddleware);

function refused(err: unknown, res: Response): boolean {
  if (!(err instanceof TeamRefusal)) return false;
  res.status(err.httpStatus).json({ error: err.message, code: err.code });
  return true;
}

// Valid roles in order of privilege
const ROLES = ['viewer', 'operator', 'admin', 'owner'] as const;
type Role = typeof ROLES[number];

// ─── GET /api/v1/organization/members — List team members
router.get('/members', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const members = await prisma.user.findMany({
      // Removed members are soft-deactivated (filing attribution survives via
      // the relation) — they must not reappear in the team table.
      where: { orgId: req.user!.orgId, isActive: true },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        _count: {
          select: { filings: true },
        },
      },
      orderBy: [
        { role: 'asc' },
        { createdAt: 'asc' },
      ],
    });

    // Sort by role privilege (owner first)
    const rolePriority: Record<string, number> = { owner: 0, admin: 1, operator: 2, viewer: 3 };
    members.sort((a, b) => (rolePriority[a.role] ?? 99) - (rolePriority[b.role] ?? 99));

    res.json({ data: members });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Org] Error listing members:');
    res.status(500).json({ error: 'Failed to list members' });
  }
});

// ─── PATCH /api/v1/organization/members/:id/role — Change member role
router.patch('/members/:id/role', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;
    const { role } = req.body;

    if (!role || !ROLES.includes(role as Role)) {
      res.status(400).json({ error: `Invalid role. Must be one of: ${ROLES.join(', ')}` });
      return;
    }

    // Can't change your own role
    if (id === req.user!.id) {
      res.status(400).json({ error: 'Cannot change your own role' });
      return;
    }

    // Only owners can promote to owner or change other owners
    const target = await prisma.user.findFirst({
      where: { id, orgId: req.user!.orgId },
    });

    if (!target) {
      res.status(404).json({ error: 'Member not found' });
      return;
    }

    if ((role === 'owner' || target.role === 'owner') && req.user!.role !== 'owner') {
      res.status(403).json({ error: 'Only owners can promote to owner or modify other owners' });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await mayBecome(tx, req.user!.orgId, { userId: req.user!.id, ...getRequestMeta(req as never) }, id, role);
      const [before] = await tx.$queryRaw<Array<{ role: string }>>`SELECT role FROM users WHERE id = ${id}::uuid AND org_id = ${req.user!.orgId}::uuid FOR UPDATE`;
      if (!before || before.role === role) return;
      await tx.user.update({ where: { id }, data: { role } });
      await record(tx, actorOf(req), { action: 'member.role_changed', entityType: 'user', entityId: id, details: { email: target.email }, changes: changesBetween(before, { role }) });
    });
    const updated = await prisma.user.findFirst({
      where: { id, orgId: req.user!.orgId },
      select: { id: true, email: true, firstName: true, lastName: true, role: true },
    });

    res.json(updated);
  } catch (err: any) {
    if (refused(err, res)) return;
    logger.error({ err: err.message }, '[Org] Error changing role:');
    res.status(500).json({ error: 'Failed to change role' });
  }
});

// ─── DELETE /api/v1/organization/members/:id — Remove member
router.delete('/members/:id', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;

    if (id === req.user!.id) {
      res.status(400).json({ error: 'Cannot remove yourself' });
      return;
    }

    const target = await prisma.user.findFirst({
      where: { id, orgId: req.user!.orgId },
    });

    if (!target) {
      res.status(404).json({ error: 'Member not found' });
      return;
    }

    if (target.role === 'owner' && req.user!.role !== 'owner') {
      res.status(403).json({ error: 'Only owners can remove other owners' });
      return;
    }

    // Deactivate instead of hard delete (preserve filing attribution)
    await prisma.$transaction(async (tx) => {
      const orgId = req.user!.orgId;
      await endMembership(tx, orgId, id, { userId: req.user!.id, ...getRequestMeta(req) }, 'Removed from the team', { lastHolder: false });
      const { count } = await tx.user.updateMany({ where: { id, orgId }, data: { isActive: false, refreshToken: null } });
      if (count === 0) throw new TeamRefusal(404, 'NOT_FOUND', 'Member not found');
      // Their API keys could still file to CBP; revoke them with the account.
      const keys = await tx.apiKey.updateMany({ where: { createdById: id, orgId, revokedAt: null }, data: { revokedAt: new Date() } });
      await record(tx, actorOf(req), { action: 'member.removed', entityType: 'user', entityId: id, details: { email: target.email, role: target.role, ...(keys.count > 0 && { apiKeysRevoked: keys.count }) } });
    });

    res.json({ message: 'Member removed', memberId: id });
  } catch (err: any) {
    if (refused(err, res)) return;
    logger.error({ err: err.message }, '[Org] Error removing member:');
    res.status(500).json({ error: 'Failed to remove member' });
  }
});

// ─── POST /api/v1/organization/invitations — Send invite
router.post('/invitations', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const schema = z.object({
      email: emailField,
      role: z.enum(['viewer', 'operator', 'admin']),
    });

    const data = schema.parse(req.body);

    // Check if already a member
    const existingUser = await prisma.user.findFirst({
      where: { email: data.email, orgId: req.user!.orgId, isActive: true },
    });
    if (existingUser) {
      res.status(409).json({ error: 'User is already a member of this organization' });
      return;
    }

    // Check seat limit
    const org = await prisma.organization.findUnique({
      where: { id: req.user!.orgId },
      select: { maxUsers: true, _count: { select: { users: { where: { isActive: true } } } } },
    });
    if (org && org._count.users >= org.maxUsers) {
      res.status(403).json({ error: `Organization has reached its member limit (${org.maxUsers})` });
      return;
    }

    // Check if pending invite already exists
    const existingInvite = await prisma.orgInvitation.findFirst({
      where: { email: data.email, orgId: req.user!.orgId, status: 'pending' },
    });
    if (existingInvite) {
      res.status(409).json({ error: 'An invitation is already pending for this email' });
      return;
    }

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const invitation = await prisma.$transaction(async (tx) => {
      const made = await tx.orgInvitation.create({
      data: {
        orgId: req.user!.orgId,
        invitedById: req.user!.id,
        email: data.email,
        role: data.role,
        token,
        expiresAt,
      },
      include: {
        invitedBy: { select: { firstName: true, lastName: true, email: true } },
        organization: { select: { name: true } },
      },
      });
      await record(tx, actorOf(req), { action: 'invitation.created', entityType: 'invitation', entityId: made.id, details: { email: data.email, role: data.role } });
      return made;
    });

    res.status(201).json({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      // The token is only emailed; owners and admins fetch the link on demand
      // (POST /invitations/:id/link), which is audited.
      invitedBy: invitation.invitedBy,
      organization: invitation.organization,
    });

    // Send invitation email (fire-and-forget)
    const inviterName = `${invitation.invitedBy.firstName} ${invitation.invitedBy.lastName}`.trim() || invitation.invitedBy.email;
    sendInvitationEmail({
      to: data.email,
      inviterName,
      organizationName: invitation.organization.name,
      role: data.role,
      inviteToken: token,
    }).catch((err) => logger.error({ err }, '[Org] Invitation email failed'));
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.flatten() });
      return;
    }
    logger.error({ err: (err as any).message }, '[Org] Error creating invitation');
    res.status(500).json({ error: 'Failed to create invitation' });
  }
});

// ─── GET /api/v1/organization/invitations — List invitations
router.get('/invitations', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invitations = await prisma.orgInvitation.findMany({
      where: { orgId: req.user!.orgId },
      // Every member can read this list, so never the token: it is a credential
      // that registers an account with the invited role.
      select: {
        id: true, email: true, role: true, status: true,
        expiresAt: true, acceptedAt: true, createdAt: true,
        invitedBy: { select: { firstName: true, lastName: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({ data: invitations });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Org] Error listing invitations:');
    res.status(500).json({ error: 'Failed to list invitations' });
  }
});

// ─── POST /api/v1/organization/invitations/:id/link — The link to share
// Owners and admins only, for an open invitation of their own org. POST, so the
// token never lands in a cache or a prefetch; each request is audited.
router.post('/invitations/:id/link', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invitation = await prisma.orgInvitation.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId, status: 'pending', expiresAt: { gt: new Date() } },
      select: { id: true, email: true, token: true },
    });
    if (!invitation) {
      res.status(404).json({ error: 'Invitation not found, already used or expired' });
      return;
    }
    await record(prisma, actorOf(req), { action: 'invitation.link_copied', entityType: 'invitation', entityId: invitation.id, details: { email: invitation.email } });
    res.json({ inviteLink: `/register?invite=${invitation.token}` });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Org] Error reading invitation link:');
    res.status(500).json({ error: 'Failed to get the invitation link' });
  }
});

// ─── DELETE /api/v1/organization/invitations/:id — Revoke invite
router.delete('/invitations/:id', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invitation = await prisma.orgInvitation.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId, status: 'pending' },
    });

    if (!invitation) {
      res.status(404).json({ error: 'Invitation not found or already used' });
      return;
    }

    const revoked = await prisma.$transaction(async (tx) => {
      // Accepted meanwhile: that one stays accepted.
      const { count } = await tx.orgInvitation.updateMany({ where: { id: invitation.id, status: 'pending' }, data: { status: 'revoked' } });
      if (count > 0) await record(tx, actorOf(req), { action: 'invitation.revoked', entityType: 'invitation', entityId: invitation.id, details: { email: invitation.email, role: invitation.role } });
      return count > 0;
    });
    if (!revoked) {
      res.status(409).json({ error: 'This invitation was used or withdrawn just now.' });
      return;
    }

    res.json({ message: 'Invitation revoked' });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Org] Error revoking invitation:');
    res.status(500).json({ error: 'Failed to revoke invitation' });
  }
});

// ─── POST /api/v1/organization/accept-invite — Accept invitation (public, auth required)
router.post('/accept-invite', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { token } = req.body;
    if (!token) {
      res.status(400).json({ error: 'Invitation token required' });
      return;
    }

    const invitation = await prisma.orgInvitation.findUnique({
      where: { token },
      include: { organization: { select: { name: true } } },
    });

    if (!invitation) {
      res.status(404).json({ error: 'Invalid invitation' });
      return;
    }

    if (invitation.status !== 'pending') {
      res.status(400).json({ error: `Invitation already ${invitation.status}` });
      return;
    }

    if (invitation.expiresAt < new Date()) {
      await prisma.orgInvitation.update({ where: { id: invitation.id }, data: { status: 'expired' } });
      res.status(400).json({ error: 'Invitation has expired' });
      return;
    }

    // Verify the invitation was issued to the calling user. Without this
    // check, anyone who obtained the token (forwarded email, intercepted
    // link, log leak) could join an arbitrary org and silently lose their
    // original org's data. /register already enforces this; this endpoint
    // was the asymmetric gap.
    if (invitation.email.toLowerCase() !== req.user!.email.toLowerCase()) {
      res.status(403).json({ error: 'This invitation was issued to a different email address.' });
      return;
    }

    // Refuse if the caller is currently the sole owner of another org —
    // accepting would leave that org with no owner. They need to transfer
    // ownership first.
    if (req.user!.role === 'owner') {
      const otherOwners = await prisma.user.count({
        where: { orgId: req.user!.orgId, role: 'owner', isActive: true, id: { not: req.user!.id } },
      });
      if (otherOwners === 0) {
        res.status(409).json({
          error: 'You are the sole owner of your current organization. Transfer ownership or delete the org before accepting this invitation.',
        });
        return;
      }
    }

    // Transfer user to the new org
    await prisma.$transaction(async (tx) => {
      await endMembership(tx, req.user!.orgId, req.user!.id, { userId: req.user!.id, ...getRequestMeta(req) }, 'Joined another organization', { lastHolder: true });
      const { count } = await tx.user.updateMany({
        where: { id: req.user!.id, orgId: req.user!.orgId },
        data: { orgId: invitation.orgId, role: invitation.role },
      });
      // A second click finds the person already there.
      if (count === 0 && await tx.user.count({ where: { id: req.user!.id, orgId: invitation.orgId } }) === 0) {
        throw new TeamRefusal(409, 'ACCOUNT_CHANGED', 'Your account changed meanwhile. Reload the page and try again.');
      }
      await tx.orgInvitation.update({
        where: { id: invitation.id },
        data: { status: 'accepted', acceptedAt: new Date() },
      });
      if (count === 0) return;
      const by = actorOf(req);
      // Both companies: the one they left cannot see the other's history.
      await record(tx, by, { action: 'member.left', entityType: 'user', entityId: by.userId, details: { email: req.user!.email } });
      await record(tx, { ...by, orgId: invitation.orgId }, { action: 'invitation.accepted', entityType: 'invitation', entityId: invitation.id, details: { email: req.user!.email, role: invitation.role } });
    });

    res.json({
      message: `You've joined ${invitation.organization.name}`,
      organization: { id: invitation.orgId, name: invitation.organization.name },
      role: invitation.role,
    });
  } catch (err: any) {
    if (refused(err, res)) return;
    logger.error({ err: err.message }, '[Org] Error accepting invitation:');
    res.status(500).json({ error: 'Failed to accept invitation' });
  }
});

// ─── GET /api/v1/organization/overview — Org overview for dashboard
// GET /api/v1/organization/cbp — the org's CBP identity, read-only for
// members (set by MyCargoLens). Includes the environment this server files to.
router.get('/cbp', async (req: AuthRequest, res: Response): Promise<void> => {
  const cfg = await loadOrgCbpConfig(req.user!.orgId);
  res.json({
    cbp: {
      filerCode: cfg?.filerCode ?? null,
      gateway: cfg?.gateway ?? 'NATIVE',
      isfFilerModeDefault: cfg?.isfFilerModeDefault ?? 'SIGMA',
      serviceCenterApprovedAt: cfg?.serviceCenterApprovedAt ?? null,
      // Left out while this user does not see in-bond sending (INBOND_NATIVE).
      ...(seesRollout(env.INBOND_NATIVE, !!req.user!.isPlatformAdmin) && { inbondApprovedAt: cfg?.inbondApprovedAt ?? null }),
      sigmaFilerCode: SIGMA_FILER_CODE,
      sigmaPortCode: SIGMA_PORT_CODE,
      environment: env.CBP_ENVIRONMENT,
      ctpatStatus: (await prisma.organization.findUnique({ where: { id: req.user!.orgId }, select: { ctpatStatus: true } }))?.ctpatStatus ?? 'UNKNOWN',
      // Who pays the org's own statements (docs/specs/cbp-ach.md), while CBP_STATEMENTS shows them.
      ...(seesRollout(env.CBP_STATEMENTS, !!req.user!.isPlatformAdmin) && { statements: await orgStatementDetails(req.user!.orgId) }),
    },
  });
});

// PATCH /api/v1/organization/cbp/statements: owners and admins say how the org pays its own
// statements (types 2 and 6) and set its payer unit number. Not there while CBP_STATEMENTS is off.
router.patch('/cbp/statements', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  if (!seesRollout(env.CBP_STATEMENTS, !!req.user!.isPlatformAdmin)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const parsed = orgDetailsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ field: i.path.join('.') || (i.code === 'unrecognized_keys' ? i.keys.join(', ') : ''), message: i.message }));
    res.status(422).json({ error: issues[0].message, code: 'INVALID', issues });
    return;
  }
  res.json({ statements: await setOrgStatementDetails(actorOf(req), req.user!.orgId, req.user!.id, parsed.data) });
});

// PATCH /api/v1/organization/cbp/ctpat — owners/admins state the org's own
// CTPAT validation as a filer. Self-attested; it only drives the foreign IOR
// pre-send warnings (services/cbp/ctpatRules.ts) and is never sent to CBP.
router.patch('/cbp/ctpat', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = z.object({ ctpatStatus: z.enum(CTPAT_STATUSES) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'ctpatStatus must be VALIDATED, CERTIFIED, NONE or UNKNOWN' });
    return;
  }
  const orgId = req.user!.orgId;
  const { ctpatStatus } = parsed.data;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: { ctpatStatus: true } });
    if (before.ctpatStatus === ctpatStatus) return;
    await tx.organization.update({ where: { id: orgId }, data: { ctpatStatus } });
    await record(tx, actorOf(req), { action: 'org.ctpat_status_set', entityType: 'organization', entityId: orgId, changes: changesBetween(before, { ctpatStatus }) });
  });
  res.json({ cbp: { ctpatStatus: parsed.data.ctpatStatus } });
});

// PATCH /api/v1/organization/cbp — owners/admins choose the default ISF filer.
// Filing under their own code needs it assigned and our queue approved first.
router.patch('/cbp', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = z.object({ isfFilerModeDefault: z.enum(['SIGMA', 'CLIENT']) }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'isfFilerModeDefault must be SIGMA or CLIENT' });
    return;
  }
  const orgId = req.user!.orgId;
  const cfg = await loadOrgCbpConfig(orgId);
  if (parsed.data.isfFilerModeDefault === 'CLIENT') {
    const ready = resolveIsfFiler(cfg, 'CLIENT');
    if (!ready.ok) {
      res.status(409).json({ error: ready.message, code: ready.code });
      return;
    }
  }
  const { isfFilerModeDefault } = parsed.data;
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    const before = await tx.orgCbpConfig.findUnique({ where: { orgId }, select: { isfFilerModeDefault: true } });
    const after = await tx.orgCbpConfig.upsert({
      where: { orgId },
      create: { orgId, isfFilerModeDefault, updatedById: req.user!.id },
      update: { isfFilerModeDefault, updatedById: req.user!.id },
    });
    const changes = changesBetween({ isfFilerModeDefault: before?.isfFilerModeDefault ?? 'SIGMA' }, { isfFilerModeDefault });
    if (changes.list.length > 0) await record(tx, actorOf(req), { action: 'org.isf_filer_default_set', entityType: 'organization', entityId: orgId, changes });
    return after;
  });
  res.json({ cbp: { isfFilerModeDefault: updated.isfFilerModeDefault } });
});

router.get('/overview', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: req.user!.orgId },
      select: {
        id: true,
        name: true,
        slug: true,
        iorNumber: true,
        ccEnvironment: true,
        maxUsers: true,
        onboardingCompleted: true,
        createdAt: true,
        _count: {
          select: {
            users: { where: { isActive: true } },
            filings: true,
            filingTemplates: true,
          },
        },
      },
    });

    if (!org) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    res.json(org);
  } catch (err: any) {
    logger.error({ err: err.message }, '[Org] Error fetching overview:');
    res.status(500).json({ error: 'Failed to fetch organization overview' });
  }
});

// ─── PATCH /api/v1/organization/onboarding — Mark onboarding complete
// requireRole gate: marks the workspace onboardingCompleted, which is the
// gating flag used elsewhere to skip first-run flows. Only owner/admin
// should be able to flip it.
router.patch('/onboarding', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    await prisma.organization.update({
      where: { id: req.user!.orgId },
      data: { onboardingCompleted: true },
    });
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Org] Error updating onboarding:');
    res.status(500).json({ error: 'Failed to update onboarding status' });
  }
});

export default router;
