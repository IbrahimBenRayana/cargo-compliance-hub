/**
 * Settings Routes
 * 
 * Manage user profile, organization settings, and CC API configuration.
 */

import { loadOrgCbpConfig } from '../services/cbp/filerIdentity.js';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requireRole } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimiter.js';
import { changesBetween } from '../services/history/changes.js';
import { actorOf, record, type Person } from '../services/history/record.js';
import logger from '../config/logger.js';

// PATCH /profile only accepts name updates. Email changes need re-verification
// against the new address — that lands in audit Phase 4 alongside the
// pendingEmail schema migration. Until then, attempts to change email through
// this endpoint are rejected with a 400 so we don't silently allow a
// zero-verification email swap (the original P0 takeover vector).
const profileUpdateSchema = z.object({
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
}).strict();

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
}).strict();

const router = Router();
router.use(authMiddleware);

// ─── GET /api/v1/settings/profile — Get current user profile
router.get('/profile', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        createdAt: true,
        lastLoginAt: true,
        organization: {
          select: {
            id: true,
            name: true,
            iorNumber: true,
            einNumber: true,
            ccEnvironment: true,
            address: true,
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.json(user);
  } catch (err: any) {
    logger.error({ err: err.message }, '[Settings] Error fetching profile:');
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

// ─── PATCH /api/v1/settings/profile — Update user profile
router.patch('/profile', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    // Pre-Zod: if the caller sent `email`, refuse explicitly so they don't
    // think a silent swap happened. The proper pendingEmail flow lands in
    // audit Phase 4 (alongside the schema migration adding pendingEmail).
    if (typeof req.body?.email === 'string' && req.body.email !== req.user!.email) {
      res.status(400).json({
        error: 'Changing email through profile settings is temporarily disabled. Contact support to update your email.',
      });
      return;
    }

    // The unchanged email may ride along (the page sends the whole form); it
    // is not an update, so drop it before the strict schema (BUG-026).
    const { email: _unchangedEmail, ...body } = (req.body ?? {}) as Record<string, unknown>;
    const parsed = profileUpdateSchema.safeParse(body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() });
      return;
    }
    const { firstName, lastName } = parsed.data;

    const id = req.user!.id;
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUniqueOrThrow({ where: { id }, select: { firstName: true, lastName: true } });
      const after = await tx.user.update({
        where: { id },
        data: { firstName, lastName },
        select: { id: true, email: true, firstName: true, lastName: true, role: true },
      });
      const changes = changesBetween(before, { firstName: after.firstName, lastName: after.lastName });
      if (changes.list.length > 0) await record(tx, actorOf(req), { action: 'user.profile_updated', entityType: 'user', entityId: id, changes });
      return after;
    });

    res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message }, '[Settings] Error updating profile:');
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// ─── POST /api/v1/settings/change-password — Change password
router.post('/change-password', authLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() });
      return;
    }
    const { currentPassword, newPassword } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { passwordHash: true },
    });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }

    if (newPassword === currentPassword) {
      res.status(400).json({ error: 'New password must be different from your current password' });
      return;
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    // Null the refresh token in the same write. A stolen refresh token would
    // otherwise keep minting access tokens for the full 7-day window even
    // after the user "changes their password to be safe" — the exact reflex
    // we want to honour.
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: req.user!.id }, data: { passwordHash, refreshToken: null } });
      await record(tx, actorOf(req), { action: 'user.password_changed', entityType: 'user', entityId: req.user!.id });
    });

    res.json({ success: true, message: 'Password changed successfully' });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Settings] Error changing password:');
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// ─── GET /api/v1/settings/organization — Get org settings
router.get('/organization', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: req.user!.orgId },
      select: {
        id: true,
        name: true,
        iorNumber: true,
        einNumber: true,
        ccEnvironment: true,
        address: true,
        phone: true,
        createdAt: true,
        _count: {
          select: {
            users: true,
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
    logger.error({ err: err.message }, '[Settings] Error fetching organization:');
    res.status(500).json({ error: 'Failed to fetch organization' });
  }
});

// ─── PATCH /api/v1/settings/organization — Update org settings
// requireRole gate: org name, IOR, EIN, address feed every CBP submission
// downstream. operator/viewer must not be able to rewrite the legal entity
// behind a filing — only owner/admin can.
router.patch('/organization', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { name, iorNumber, einNumber, address, phone, website } = req.body;

    // Org IOR/EIN flow into every CBP submission downstream: whoever rewrites
    // them is in the history, with what stood there before.
    const orgId = req.user!.orgId;
    const KEPT = { name: true, iorNumber: true, einNumber: true, address: true, phone: true, website: true } as const;
    const updated = await prisma.$transaction(async (tx) => {
      // Held until the end, so two saves at once each tell what they changed.
      await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
      const before = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: KEPT });
      const { id, ccEnvironment, ...after } = await tx.organization.update({
        where: { id: orgId },
        data: { name, iorNumber, einNumber, address, phone, website },
        select: { id: true, ccEnvironment: true, ...KEPT },
      });
      const changes = changesBetween(before, after);
      if (changes.list.length > 0) await record(tx, actorOf(req), { action: 'organization.updated', entityType: 'organization', entityId: orgId, changes });
      return { id, ccEnvironment, ...after };
    });

    res.json(updated);
  } catch (err: any) {
    logger.error({ err: err.message }, '[Settings] Error updating organization:');
    res.status(500).json({ error: 'Failed to update organization' });
  }
});

// ─── GET /api/v1/settings/audit-log — Get audit log
router.get('/audit-log', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);
    const entityType = req.query.entityType as string;
    const action = req.query.action as string;

    // Everything in the company for its owners and admins; the others see what they did themselves.
    const seesAll = req.user!.role === 'owner' || req.user!.role === 'admin';
    const where: any = { orgId: req.user!.orgId, ...(!seesAll && { userId: req.user!.id }) };
    if (entityType) where.entityType = entityType;
    if (action) where.action = { contains: action, mode: 'insensitive' };

    const [data, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: {
            select: { firstName: true, lastName: true, email: true },
          },
        },
      }),
      prisma.auditLog.count({ where }),
    ]);

    res.json({
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (err: any) {
    logger.error({ err: err.message }, '[Settings] Error fetching audit log:');
    res.status(500).json({ error: 'Failed to fetch audit log' });
  }
});

// ─── Entry number blocks — the filer's pre-issued ranges ─────────────
//
// Reads are open to every org member (the wizard shows remaining counts);
// writes are owner/admin only — a wrong range corrupts every entry number
// drawn from it. Sequences are the 7-digit filer-assigned part; check
// digits are computed at draw time (services/entryNumberBlocks.ts).

// The filer code comes from the org's CBP setup (OrgCbpConfig, set by
// MyCargoLens), never from the client: a sent value must match it.
const entryBlockCreateSchema = z.object({
  filerCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3}$/, 'Filer code must be 3 letters/digits').optional(),
  rangeStart: z.number().int().min(1).max(9_999_999),
  rangeEnd: z.number().int().min(1).max(9_999_999),
  label: z.string().trim().max(100).optional(),
}).strict().refine((b) => b.rangeEnd >= b.rangeStart, {
  path: ['rangeEnd'],
  message: 'Range end must be ≥ range start',
});

const entryBlockUpdateSchema = z.object({
  active: z.boolean().optional(),
  label: z.string().trim().max(100).nullable().optional(),
  rangeEnd: z.number().int().min(1).max(9_999_999).optional(),
}).strict();

/** Shape a block row for the API: usage counters included. */
export function serializeEntryBlock(b: {
  id: string; filerCode: string; rangeStart: number; rangeEnd: number;
  nextSequence: number; active: boolean; label: string | null; createdAt: Date;
}) {
  return {
    id: b.id,
    filerCode: b.filerCode,
    rangeStart: b.rangeStart,
    rangeEnd: b.rangeEnd,
    nextSequence: b.nextSequence,
    active: b.active,
    label: b.label,
    createdAt: b.createdAt,
    used: Math.min(b.nextSequence, b.rangeEnd + 1) - b.rangeStart,
    remaining: Math.max(0, b.rangeEnd - b.nextSequence + 1),
    exhausted: b.nextSequence > b.rangeEnd,
  };
}

// GET /api/v1/settings/entry-blocks — list the org's blocks
router.get('/entry-blocks', async (req: AuthRequest, res: Response): Promise<void> => {
  const blocks = await prisma.entryNumberBlock.findMany({
    where: { orgId: req.user!.orgId },
    orderBy: { createdAt: 'asc' },
  });
  res.json({ data: blocks.map(serializeEntryBlock) });
});

/**
 * Register an entry number block for an org: from Settings by its owner or
 * admin, or from /admin by MyCargoLens staff. One set of rules for both.
 */
export async function createEntryBlockFor(by: Person, req: Request, res: Response): Promise<void> {
  const { orgId } = by;
  const parsed = entryBlockCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
    return;
  }
  const { rangeStart, rangeEnd, label } = parsed.data;
  const cbp = await loadOrgCbpConfig(orgId);
  if (!cbp?.filerCode) {
    res.status(409).json({
      error: 'Your CBP filer code is not set up yet. Contact MyCargoLens support to complete your CBP setup.',
      code: 'CBP_SETUP_INCOMPLETE',
    });
    return;
  }
  const filerCode = cbp.filerCode;
  if (parsed.data.filerCode && parsed.data.filerCode !== filerCode) {
    res.status(422).json({
      error: `Entry number ranges must use your filer code ${filerCode}.`,
      code: 'ENTRY_FILER_MISMATCH',
    });
    return;
  }

  // Overlapping ranges for the same filer code would double-issue numbers,
  // across every org (a filer code is one CBP identity).
  const overlap = await prisma.entryNumberBlock.findFirst({
    where: {
      filerCode,
      rangeStart: { lte: rangeEnd },
      rangeEnd: { gte: rangeStart },
    },
    select: { id: true, rangeStart: true, rangeEnd: true },
  });
  if (overlap) {
    res.status(409).json({
      error: `Range overlaps an existing ${filerCode} block (${overlap.rangeStart}–${overlap.rangeEnd}). Entry numbers must never be issued twice.`,
    });
    return;
  }

  const block = await prisma.$transaction(async (tx) => {
    const made = await tx.entryNumberBlock.create({
      data: { orgId, filerCode, rangeStart, rangeEnd, nextSequence: rangeStart, label: label ?? null },
    });
    await record(tx, by, { action: 'entry_block.create', entityType: 'entry_number_block', entityId: made.id, details: { filerCode, rangeStart, rangeEnd } });
    return made;
  });

  res.status(201).json({ data: serializeEntryBlock(block) });
}

// POST /api/v1/settings/entry-blocks — register a new block
router.post('/entry-blocks', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  await createEntryBlockFor(actorOf(req), req, res);
});

// PATCH /api/v1/settings/entry-blocks/:id — activate/deactivate, relabel, extend
router.patch('/entry-blocks/:id', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = entryBlockUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
    return;
  }

  const block = await prisma.entryNumberBlock.findFirst({
    where: { id, orgId: req.user!.orgId },
  });
  if (!block) {
    res.status(404).json({ error: 'Entry number block not found' });
    return;
  }

  // A shrunk range must never un-issue numbers already drawn.
  if (parsed.data.rangeEnd !== undefined) {
    const floor = Math.max(block.rangeStart, block.nextSequence - 1);
    if (parsed.data.rangeEnd < floor) {
      res.status(400).json({
        error: `Range end cannot go below ${floor} — numbers up to ${block.nextSequence - 1} are already drawn.`,
      });
      return;
    }
    // Extending must not collide with a neighbouring block either.
    const overlap = await prisma.entryNumberBlock.findFirst({
      where: {
        filerCode: block.filerCode,
        id: { not: block.id },
        rangeStart: { lte: parsed.data.rangeEnd },
        rangeEnd: { gte: block.rangeStart },
      },
      select: { id: true, rangeStart: true, rangeEnd: true },
    });
    if (overlap) {
      res.status(409).json({
        error: `Extended range would overlap the ${block.filerCode} block ${overlap.rangeStart}–${overlap.rangeEnd}.`,
      });
      return;
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const { active, label, rangeEnd } = parsed.data;
    const after = await tx.entryNumberBlock.update({ where: { id: block.id }, data: { active, label, rangeEnd } });
    const seen = (b: typeof after) => ({ active: b.active, label: b.label, rangeEnd: b.rangeEnd });
    const changes = changesBetween(seen(block), seen(after));
    if (changes.list.length > 0) await record(tx, actorOf(req), { action: 'entry_block.update', entityType: 'entry_number_block', entityId: block.id, details: { filerCode: block.filerCode }, changes });
    return after;
  });

  res.json({ data: serializeEntryBlock(updated) });
});

export default router;
