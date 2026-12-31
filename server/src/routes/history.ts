/** The history of who did what: of one filing, and of the company. */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { historyLimiter } from '../middleware/rateLimiter.js';
import { companyHistory, FILING_KINDS, filingHistory, historyPeople, TOPIC_NAMES } from '../services/history/read.js';

const router = Router();
router.use(authMiddleware as never);

const readerOf = (req: AuthRequest) => ({ orgId: req.user!.orgId, userId: req.user!.id, role: req.user!.role });
const page = z.coerce.number().int().min(1).max(100_000).catch(1);
const filter = z.object({
  person: z.string().uuid().optional(),
  topic: z.enum(TOPIC_NAMES).optional(),
  from: z.coerce.date().optional(),
  until: z.coerce.date().optional(),
  before: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  /** The download reads 500 at a time. */
  size: z.coerce.number().int().min(1).max(500).default(30),
});

/** Of the company. Who may read whose is decided in the service. */
router.get('/', historyLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const { success, data } = filter.safeParse(req.query);
  // Never a longer list than was asked for because a filter could not be read.
  if (success) res.json(await companyHistory(readerOf(req), data));
  else res.status(400).json({ error: 'That filter could not be read.' });
});

router.get('/people', historyLimiter, async (req: AuthRequest, res: Response): Promise<void> => { res.json({ data: await historyPeople(readerOf(req)) }); });

/** Everybody in the company who may open the filing may read this. */
const asked = z.object({ kind: z.enum(FILING_KINDS), id: z.string().uuid() });
router.get('/:kind/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const { success, data } = asked.safeParse(req.params);
  const found = success && await filingHistory(req.user!.orgId, data.kind, data.id, page.parse(req.query.page));
  if (found) res.json(found);
  else res.status(404).json({ error: 'Filing not found' });
});

export default router;
