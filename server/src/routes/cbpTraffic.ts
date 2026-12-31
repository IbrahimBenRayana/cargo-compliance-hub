/**
 * CBP traffic console API (native go-live 1.8; audit FNA-18, UOP-08).
 * Platform admins only. Views of what crossed the wire: the connection
 * (environment, queue manager, health), transmissions, and every inbound CBP
 * message including the unmatched ones nobody claimed. Two actions: settle a
 * send nobody knows whether CBP received (services/cbp/resolveSend.ts), and
 * settle a message that matches no filing or cannot be read
 * (services/cbp/reviewMessage.ts).
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest, requirePlatformAdmin } from '../middleware/auth.js';
import { cbpTransport } from '../services/cbp/transport.js';
import { getRequestMeta } from '../services/auditLog.js';
import { inboundEnvironment } from '../services/cbp/inboundJob.js';
import { UNMATCHED } from '../services/cbp/failingMessages.js';
import { reviewMessage, reviewUnreadable } from '../services/cbp/reviewMessage.js';
import { mayBeRejected, resolveSend } from '../services/cbp/resolveSend.js';
import { listStatementsAsStaff, readStatementAsStaff } from '../services/cbp/statementsView.js';

const router = Router();
router.use(authMiddleware);
router.use(requirePlatformAdmin);

/** What our staff did to a send or a message, and who. */
const lastAudit = (action: string, entityId: string) => prisma.auditLog.findFirst({
  where: { action, entityId },
  orderBy: { createdAt: 'desc' },
  select: { newValue: true, createdAt: true, user: { select: { email: true } } },
});

const take = (v: unknown, max = 100) => Math.min(Math.max(Number(v) || 50, 1), max);

// GET /connection — environment, bridge health and traffic counters.
router.get('/connection', async (_req: AuthRequest, res: Response): Promise<void> => {
  const environment = inboundEnvironment();
  const [health, lastInbound, pending, unmatched, unknown] = await Promise.all([
    cbpTransport.healthcheck(),
    prisma.cbpInboundMessage.findFirst({ where: { environment }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
    prisma.cbpInboundMessage.count({ where: { environment, dispatchedAt: null } }),
    prisma.cbpInboundMessage.count({ where: { environment, ...UNMATCHED } }),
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

// GET /statements: every CBP statement here, held ones first (docs/specs/cbp-ach.md), whatever CBP_STATEMENTS says.
router.get('/statements', async (_req: AuthRequest, res: Response): Promise<void> => {
  res.json({ statements: await listStatementsAsStaff(inboundEnvironment()) });
});

router.get('/statements/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = z.string().uuid().safeParse(req.params.id);
  const statement = id.success ? await readStatementAsStaff(id.data) : null;
  if (statement) res.json({ statement });
  else res.status(404).json({ error: 'Statement not found' });
});

// GET /inbound?filter=all|unmatched|pending&take=
router.get('/inbound', async (req: AuthRequest, res: Response): Promise<void> => {
  const filter = String(req.query.filter ?? 'all');
  const where = {
    environment: inboundEnvironment(),
    ...(filter === 'unmatched' ? UNMATCHED : {}),
    ...(filter === 'pending' ? { dispatchedAt: null } : {}),
  };
  const rows = await prisma.cbpInboundMessage.findMany({
    where,
    orderBy: [{ receivedAt: 'desc' }, { part: 'asc' }],
    take: take(req.query.take),
    select: {
      id: true, application: true, userDataTag: true, receivedAt: true, dispatchedAt: true,
      matchedEntityType: true, matchedEntityId: true, transmissionId: true, parseError: true, reviewedAt: true,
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
  const settled = row.reviewedAt && (await lastAudit('cbp.message_reviewed', row.id));
  res.json({ message: { ...row, review: settled ? { reason: (settled.newValue as { reason: string }).reason, at: settled.createdAt, by: settled.user?.email ?? null } : null } });
});

/** Enough to see what it is about; the whole original is in the database. */
const SHOWN_BYTES = 20_000;

// GET /unreadable: messages MQ could not read, or that we could only store with a character replaced, and nobody settled yet.
router.get('/unreadable', async (_req: AuthRequest, res: Response): Promise<void> => {
  const rows = await prisma.$queryRaw<Array<{ id: string; mqMessageId: string; reasonCode: number | null; ccsid: number | null; firstSeenAt: Date; size: number | null; start: Uint8Array | null }>>`
    SELECT id, mq_message_id AS "mqMessageId", reason_code AS "reasonCode", ccsid, first_seen_at AS "firstSeenAt", octet_length(raw) AS size, substring(raw from 1 for ${SHOWN_BYTES}::int) AS start
    FROM cbp_unreadable_messages WHERE environment = ${inboundEnvironment()} AND reviewed_at IS NULL
    ORDER BY first_seen_at DESC LIMIT 50`;
  // Byte by byte: every byte shows as something, whatever character set it was in.
  res.json({ messages: rows.map(({ start, ...m }) => ({ ...m, text: start && Buffer.from(start).toString('latin1') })) });
});

const reason = z.string().trim().min(10, 'Say what you found, in a sentence').max(1000);

// POST /inbound/:id/review: our staff settle a message that matches no filing.
router.post('/inbound/:id/review', (req: AuthRequest, res: Response) => settle(req, res, reviewMessage));
// POST /unreadable/:id/review: the same for one that cannot be read.
router.post('/unreadable/:id/review', (req: AuthRequest, res: Response) => settle(req, res, reviewUnreadable));

async function settle(req: AuthRequest, res: Response, review: typeof reviewMessage): Promise<void> {
  const id = z.string().uuid().safeParse(req.params.id);
  const body = z.object({ reason }).strict().safeParse(req.body);
  if (id.success && !body.success) {
    res.status(400).json({ error: body.error.issues[0].message });
    return;
  }
  const result = id.success ? await review({ id: id.data, reason: body.data!.reason, userId: req.user!.id, ...getRequestMeta(req) }) : 'not_found';
  if (result === 'done') res.json({ ok: true });
  else if (result === 'not_found') res.status(404).json({ error: 'Message not found' });
  else res.status(409).json({ error: 'This message is reviewed already, or it belongs to a filing. Load the page again.' });
}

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
  const settled = await lastAudit('cbp.send_resolved', row.id);
  const { status, reason, checkedWhere } = (settled?.newValue ?? {}) as { status?: string; reason?: string; checkedWhere?: string };
  res.json({ transmission: { ...row, mayBeRejected: await mayBeRejected(row), resolution: settled ? { status, reason, checkedWhere, at: settled.createdAt, by: settled.user?.email ?? null } : null } });
});

const resolveSchema = z.object({
  outcome: z.enum(['RECEIVED', 'NOT_RECEIVED']),
  reason,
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
