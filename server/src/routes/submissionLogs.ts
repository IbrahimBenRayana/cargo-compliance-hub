import { Router, Response } from 'express';
import { prisma } from '../config/database.js';
import { loadTransmissionLog, transmissionLogWhere } from '../services/cbp/transmissionLog.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';

/** Older rows hold replies as they came; the service they went through is not named to customers. */
function withoutVendor<T>(row: T): T {
  const text = JSON.stringify(row);
  if (!/customs\s*city/i.test(text)) return row;
  return JSON.parse(text.replace(/[\w.-]*customscity\.[a-z]+/gi, 'filing service').replace(/customs\s*city/gi, 'filing service'));
}

const router = Router();
router.use(authMiddleware);

// ─── GET /api/v1/submission-logs — CBP transmissions and API calls, as one list ──────
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const {
    filingId,
    page = '1',
    limit = '50',
  } = req.query as Record<string, string>;

  const pageNum = Math.max(1, parseInt(page) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(limit) || 50));
  const skip = (pageNum - 1) * pageSize;

  const where: any = { orgId: req.user!.orgId };
  if (filingId) where.filingId = filingId;
  // Background status checks are GETs and outnumber everything else many
  // times over; `sends=1` leaves only the calls that sent something.
  if (req.query.sends === '1') where.method = { not: 'GET' };

  // Native filings are recorded as CBP transmissions, everything else as API
  // calls. The page shows one list, so both are ranked by time (ids only)
  // before the page is cut, then only that page's rows are read in full.
  const cbpWhere = transmissionLogWhere(req.user!.orgId, filingId || undefined);
  const newest = { orderBy: [{ createdAt: 'desc' as const }, { id: 'asc' as const }], take: skip + pageSize, select: { id: true, createdAt: true } };
  const [calls, sent, callCount, sentCount] = await Promise.all([
    prisma.submissionLog.findMany({ where, ...newest }),
    prisma.cbpTransmission.findMany({ where: cbpWhere, ...newest }),
    prisma.submissionLog.count({ where }),
    prisma.cbpTransmission.count({ where: cbpWhere }),
  ]);
  const ranked = [...calls.map((r) => ({ ...r, native: false })), ...sent.map((r) => ({ ...r, native: true }))]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
    .slice(skip, skip + pageSize);

  const [logs, cbp] = await Promise.all([
    prisma.submissionLog.findMany({
      where: { orgId: req.user!.orgId, id: { in: ranked.filter((r) => !r.native).map((r) => r.id) } },
      include: {
        filing: {
          select: { id: true, filingType: true, masterBol: true, status: true },
        },
        user: {
          select: { firstName: true, lastName: true, email: true },
        },
      },
    }),
    loadTransmissionLog(req.user!.orgId, ranked.filter((r) => r.native).map((r) => r.id)),
  ]);
  const callOf = new Map(logs.map((l) => [l.id, withoutVendor(l)]));
  const total = callCount + sentCount;

  res.json({
    data: ranked.map((r) => (r.native ? { id: r.id, createdAt: r.createdAt, cbp: cbp.get(r.id) } : callOf.get(r.id))),
    pagination: {
      total,
      page: pageNum,
      limit: pageSize,
      totalPages: Math.ceil(total / pageSize),
    },
  });
});

export default router;
