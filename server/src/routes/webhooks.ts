/**
 * Webhook endpoint management (JWT-authed, owner/admin) for the public API.
 *
 * Customers register callback URLs that MyCargoLens POSTs to on filing/entry
 * status changes (see services/webhooks.ts for delivery + signing). The signing
 * secret (whsec_…) is returned in full only on create / rotate and masked
 * everywhere else.
 */
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requireRole } from '../middleware/auth.js';
import { WEBHOOK_EVENTS, generateWebhookSecret } from '../services/webhooks.js';
import { changesBetween } from '../services/history/changes.js';
import { actorOf, record } from '../services/history/record.js';
import { assertPublicWebhookUrl, SsrfError } from '../services/ssrfGuard.js';

const router = Router();
router.use(authMiddleware);

// Non-secret projection (never exposes `secret`).
const PUBLIC_FIELDS = {
  id: true, url: true, secretPrefix: true, events: true, active: true,
  description: true, lastStatus: true, lastError: true, lastDeliveryAt: true,
  createdAt: true, updatedAt: true,
} as const;

/** Only the host: the rest of the address can be a password of the other system. */
const hostOf = (url: string) => new URL(url).host;
/** Held until the transaction ends, so two saves at once each tell what they changed. */
async function held(tx: Prisma.TransactionClient, id: string, orgId: string) {
  await tx.$queryRaw`SELECT 1 FROM webhook_endpoints WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.webhookEndpoint.findFirst({ where: { id, orgId } });
}
const NOT_FOUND = { error: 'Webhook endpoint not found.' };
const isId = (id: string) => z.string().uuid().safeParse(id).success;

const createSchema = z.object({
  url: z.string().url().max(2048),
  // Empty array = subscribe to all events.
  events: z.array(z.enum(WEBHOOK_EVENTS)).default([]),
  description: z.string().max(200).optional(),
});

const updateSchema = z.object({
  url: z.string().url().max(2048).optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).optional(),
  active: z.boolean().optional(),
  description: z.string().max(200).nullish(),
});

// GET /api/v1/webhooks — list this org's endpoints (secret masked).
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const endpoints = await prisma.webhookEndpoint.findMany({
    where: { orgId: req.user!.orgId },
    orderBy: { createdAt: 'desc' },
    select: PUBLIC_FIELDS,
  });
  res.json({ webhooks: endpoints, availableEvents: WEBHOOK_EVENTS });
});

// POST /api/v1/webhooks — create an endpoint (owner/admin). Returns the secret once.
router.post('/', requireRole('owner', 'admin'), requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    await assertPublicWebhookUrl(parsed.data.url);
  } catch (err) {
    if (err instanceof SsrfError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
  const { secret, prefix } = generateWebhookSecret();
  const created = await prisma.$transaction(async (tx) => {
    const made = await tx.webhookEndpoint.create({
    data: {
      orgId: req.user!.orgId,
      url: parsed.data.url,
      events: parsed.data.events,
      description: parsed.data.description ?? null,
      secret,
      secretPrefix: prefix,
      createdById: req.user!.id,
    },
    select: PUBLIC_FIELDS,
    });
    await record(tx, actorOf(req), { action: 'webhook.created', entityType: 'webhook', entityId: made.id, details: { host: hostOf(made.url), events: made.events } });
    return made;
  });
  // The signing secret is shown exactly once.
  res.status(201).json({ ...created, secret });
});

// PATCH /api/v1/webhooks/:id — update url/events/active/description (owner/admin).
router.patch('/:id', requireRole('owner', 'admin'), requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (parsed.data.url !== undefined) {
    try {
      await assertPublicWebhookUrl(parsed.data.url);
    } catch (err) {
      if (err instanceof SsrfError) {
        res.status(400).json({ error: err.message });
        return;
      }
      throw err;
    }
  }
  const id = String(req.params.id);
  const updated = isId(id) && await prisma.$transaction(async (tx) => {
    const before = await held(tx, id, req.user!.orgId);
    if (!before) return null;
    const { url, events, active, description } = parsed.data;
    const after = await tx.webhookEndpoint.update({ where: { id }, data: { url, events, active, description }, select: PUBLIC_FIELDS });
    const seen = (e: Pick<typeof before, 'events' | 'active' | 'description'>) => ({ events: e.events, active: e.active, description: e.description });
    const changes = changesBetween(seen(before), seen(after));
    if (after.url !== before.url) changes.list.unshift({ field: 'url', from: hostOf(before.url), to: hostOf(after.url) });
    if (changes.list.length > 0) await record(tx, actorOf(req), { action: 'webhook.updated', entityType: 'webhook', entityId: id, details: { host: hostOf(after.url) }, changes });
    return after;
  });
  if (!updated) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.json(updated);
});

// POST /api/v1/webhooks/:id/rotate — regenerate the signing secret (owner/admin).
router.post('/:id/rotate', requireRole('owner', 'admin'), requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const { secret, prefix } = generateWebhookSecret();
  const updated = isId(id) && await prisma.$transaction(async (tx) => {
    if (!await held(tx, id, req.user!.orgId)) return null;
    const after = await tx.webhookEndpoint.update({ where: { id }, data: { secret, secretPrefix: prefix }, select: PUBLIC_FIELDS });
    await record(tx, actorOf(req), { action: 'webhook.secret_rotated', entityType: 'webhook', entityId: id, details: { host: hostOf(after.url) } });
    return after;
  });
  if (!updated) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.json({ ...updated, secret });
});

// DELETE /api/v1/webhooks/:id — remove an endpoint (owner/admin).
router.delete('/:id', requireRole('owner', 'admin'), async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const gone = isId(id) && await prisma.$transaction(async (tx) => {
    const before = await held(tx, id, req.user!.orgId);
    if (!before) return null;
    await tx.webhookEndpoint.delete({ where: { id } });
    await record(tx, actorOf(req), { action: 'webhook.deleted', entityType: 'webhook', entityId: id, details: { host: hostOf(before.url) } });
    return before;
  });
  if (!gone) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.json({ success: true });
});

export default router;
