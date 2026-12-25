/**
 * CBP traffic console API (native go-live 1.8; audit FNA-18, UOP-08).
 * Platform admins only. Views of what crossed the wire: the connection
 * (environment, queue manager, health), transmissions, and every inbound CBP
 * message including the unmatched ones nobody claimed. The one action settles
 * a send nobody knows whether CBP received (services/cbp/resolveSend.ts).
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requirePlatformAdmin } from '../middleware/auth.js';
import { cbpTransport } from '../services/cbp/transport.js';
import { getRequestMeta } from '../services/auditLog.js';
import { inboundEnvironment } from '../services/cbp/inboundJob.js';
import { resolveSend } from '../services/cbp/resolveSend.js';

const router = Router();
router.use(authMiddleware);
router.use(requirePlatformAdmin);

const take = (v: unknown, max = 100) => Math.min(Math.max(Number(v) || 50, 1), max);

// GET /connection — environment, bridge health and traffic counters.
router.get('/connection', async (_req: AuthRequest, res: Response): Promise<void> => {
  const environment = inboundEnvironment();
  const [health, lastInbound, pending, unmatched, unknown] = await Promise.all([
    cbpTransport.healthcheck(),
    prisma.cbpInboundMessage.findFirst({ where: { environment }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
    prisma.cbpInboundMessage.count({ where: { environment, dispatchedAt: null } }),
    prisma.cbpInboundMessage.count({ where: { environment, dispatchedAt: { not: null }, matchedEntityId: null } }),
    prisma.cbpTransmission.count({ where: { environment, status: 'UNKNOWN' } }),
  ]);
  res.json({
    environment,
    transport: cbpTransport.kind,
    health,
    lastInboundAt: lastInbound?.receivedAt ?? null,
    counts: { pendingDispatch: pending, unmatched, unknownOutcome: unknown },
  });
});

// GET /transmissions?status=&take=
router.get('/transmissions', async (req: AuthRequest, res: Response): Promise<void> => {
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
  const rows = await prisma.cbpTransmission.findMany({
    where: { environment: inboundEnvironment(), ...(status ? { status } : {}) },
    orderBy: { createdAt: 'desc' },
    take: take(req.query.take),
    select: {
      id: true, orgId: true, application: true, action: true, entityType: true, entityId: true,
      filerCode: true, userDataTag: true, entryNumber: true, isfTransactionNumber: true,
      status: true, sentAt: true, respondedAt: true, lastError: true, createdAt: true,
      _count: { select: { inbound: true } },
    },
  });
  res.json({ transmissions: rows });
});

// GET /inbound?filter=all|unmatched|pending&take=
router.get('/inbound', async (req: AuthRequest, res: Response): Promise<void> => {
  const filter = String(req.query.filter ?? 'all');
  const where = {
    environment: inboundEnvironment(),
    ...(filter === 'unmatched' ? { dispatchedAt: { not: null }, matchedEntityId: null } : {}),
    ...(filter === 'pending' ? { dispatchedAt: null } : {}),
  };
  const rows = await prisma.cbpInboundMessage.findMany({
    where,
    orderBy: [{ receivedAt: 'desc' }, { part: 'asc' }],
    take: take(req.query.take),
    select: {
      id: true, application: true, userDataTag: true, receivedAt: true, dispatchedAt: true,
      matchedEntityType: true, matchedEntityId: true, transmissionId: true, parseError: true,
    },
  });
  res.json({ messages: rows });
});

// GET /inbound/:id — the raw message as received plus its parsed summary.
router.get('/inbound/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const row = await prisma.cbpInboundMessage.findUnique({ where: { id: String(req.params.id) } });
  if (!row) {
    res.status(404).json({ error: 'Message not found' });
    return;
  }
  res.json({ message: row });
});

// GET /transmissions/:id — the wire as sent, every response it drew, and how our staff settled it, if they did.
router.get('/transmissions/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const row = await prisma.cbpTransmission.findUnique({
    where: { id: String(req.params.id) },
    include: { inbound: { orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }] } },
  });
  if (!row) {
    res.status(404).json({ error: 'Transmission not found' });
    return;
  }
  const settled = await prisma.auditLog.findFirst({
    where: { action: 'cbp.send_resolved', entityType: 'cbp_transmission', entityId: row.id },
    orderBy: { createdAt: 'desc' },
    select: { newValue: true, createdAt: true, user: { select: { email: true } } },
  });
  const { status, reason, checkedWhere } = (settled?.newValue ?? {}) as { status?: string; reason?: string; checkedWhere?: string };
  res.json({ transmission: { ...row, resolution: settled ? { status, reason, checkedWhere, at: settled.createdAt, by: settled.user?.email ?? null } : null } });
});

const resolveSchema = z.object({
  outcome: z.enum(['RECEIVED', 'NOT_RECEIVED']),
  reason: z.string().trim().min(10, 'Say what you found, in a sentence').max(1000),
  checkedWhere: z.string().trim().min(3, 'Say where you checked').max(200),
  reviewed: z.array(z.string().uuid()).max(500).default([]),
}).strict();

// POST /transmissions/:id/resolve — our staff settle a send with an unknown outcome.
router.post('/transmissions/:id/resolve', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json({ error: 'Transmission not found' });
    return;
  }
  const body = resolveSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  const result = await resolveSend({ id: id.data, ...body.data, userId: req.user!.id, ...getRequestMeta(req) });
  if (result.ok) res.json({ status: result.status });
  else res.status(result.code === 'NOT_FOUND' ? 404 : 409).json(result);
});

export default router;
