/** Who did what to a filing. Everybody in the company who may open the filing may read it. */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { FILING_KINDS, filingHistory } from '../services/history/read.js';

const router = Router();
router.use(authMiddleware as never);

const asked = z.object({ kind: z.enum(FILING_KINDS), id: z.string().uuid() });
const page = z.coerce.number().int().min(1).max(100_000).catch(1);

router.get('/:kind/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const { success, data } = asked.safeParse(req.params);
  const found = success && await filingHistory(req.user!.orgId, data.kind, data.id, page.parse(req.query.page));
  if (found) res.json(found);
  else res.status(404).json({ error: 'Filing not found' });
});

export default router;
