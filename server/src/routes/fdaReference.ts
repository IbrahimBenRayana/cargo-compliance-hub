/**
 * FDA reference data for the wizard (docs/specs/fda-pga.md, Reference data).
 * Read-only, and only FDA's own public codes and wording, except the
 * caller's org's own past product codes.
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { searchProductCodes } from '../services/pga/fda/reference/knownCodeStore.js';

const router = Router();
router.use(authMiddleware);

const productCodeQuery = z.object({
  q: z.string().trim().max(80).optional(),
  program: z.string().regex(/^[A-Z]{3}$/).optional(),
  processing: z.string().regex(/^[A-Z0-9]{1,4}$/).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

// ── GET /product-codes — known FDA product codes, the org's own first ──
router.get('/product-codes', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = productCodeQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query params', details: parsed.error.flatten() });
    return;
  }
  const result = await searchProductCodes(prisma, { orgId: req.user!.orgId, ...parsed.data });
  res.set('Cache-Control', 'private, no-store').json(result);
});

export default router;
