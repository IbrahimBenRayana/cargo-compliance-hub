/** Audit packs. For owners and admins: they hold importer numbers in full. */
import { Router, type Response } from 'express';
import { z } from 'zod';
import logger from '../config/logger.js';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.js';
import { auditPackLimiter } from '../middleware/rateLimiter.js';
import { planFiling, recordPack, writePack, type PackPlan } from '../services/auditPack/pack.js';
import { Gone } from '../services/auditPack/zip.js';
import { actorOf } from '../services/history/record.js';
import { FILING_KINDS } from '../services/history/read.js';
import { contentDispositionAttachment } from '../utils/httpHeaders.js';

const router = Router();
router.use(authMiddleware as never, requireRole('owner', 'admin') as never);

/** Companies a pack is being made for. */
const busy = new Set<string>();

async function send(req: AuthRequest, res: Response, planned: () => Promise<PackPlan | null>): Promise<void> {
  const by = actorOf(req);
  if (busy.has(by.orgId)) { res.status(409).json({ error: 'An audit pack is being made for your company already. Try again when it is done.', code: 'PACK_BUSY' }); return; }
  busy.add(by.orgId);
  try {
    const plan = await planned();
    if (!plan) { res.status(404).json({ error: 'Filing not found' }); return; }
    await recordPack(by, plan);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDispositionAttachment(plan.fileName));
    res.setHeader('Cache-Control', 'no-store');
    await writePack(by, plan, res);
  } catch (err) {
    if (!(err instanceof Gone)) logger.error({ err, orgId: by.orgId }, '[AuditPack] Not finished');
    if (!res.headersSent) throw err;
    // Cut off, so that half a pack is a failed download and not a pack.
    res.destroy();
  } finally {
    busy.delete(by.orgId);
  }
}

const asked = z.object({ kind: z.enum(FILING_KINDS), id: z.string().uuid() });
router.get('/:kind/:id', auditPackLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const { success, data } = asked.safeParse(req.params);
  await send(req, res, async () => (success ? planFiling(req.user!.orgId, data.kind, data.id) : null));
});

export default router;
