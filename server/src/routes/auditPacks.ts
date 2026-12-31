/** Audit packs. For owners and admins: they hold importer numbers in full. */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import logger from '../config/logger.js';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.js';
import { auditPackLimiter, historyLimiter } from '../middleware/rateLimiter.js';
import { planFiling, planMany, recordPack, sizeOf, writePack, type PackPlan } from '../services/auditPack/pack.js';
import { Gone } from '../services/auditPack/zip.js';
import { actorOf } from '../services/history/record.js';
import { FILING_KINDS } from '../services/history/read.js';
import { seesRollout } from '../services/rollout.js';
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
    if (!plan) { res.status(404).json({ error: 'Not found' }); return; }
    const { problem } = await sizeOf(by.orgId, plan);
    if (problem) { res.status(422).json({ error: problem, code: 'PACK_SIZE' }); return; }
    await recordPack(by, plan);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDispositionAttachment(plan.fileName));
    res.setHeader('Cache-Control', 'no-store');
    await writePack(by, plan, res);
  } catch (err) {
    if (!(err instanceof Gone)) logger.error({ err, orgId: by.orgId }, '[AuditPack] Not finished');
    if (!res.headersSent) {
      for (const h of ['Content-Type', 'Content-Disposition']) res.removeHeader(h);
      throw err;
    }
    // Cut off, so that half a pack is a failed download and not a pack.
    res.destroy();
  } finally {
    busy.delete(by.orgId);
  }
}

const day = z.string().regex(/^\d{4}-\d\d-\d\d$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d));
const wanted = z.object({ client: z.string().uuid().optional(), first: day.optional(), last: day.optional() })
  .refine((w) => w.client || (w.first && w.last)).refine((w) => !w.first || !w.last || w.first <= w.last);

/** The filings sent for a client, in a period, or both; and what that comes to, to ask before. */
function many(answer: (req: AuthRequest, res: Response, planned: () => Promise<PackPlan | null>) => Promise<void>) {
  return async (req: AuthRequest, res: Response): Promise<void> => {
    const { success, data } = wanted.safeParse(req.query);
    if (!success) { res.status(400).json({ error: 'Choose a client, or the first and last day of a period.' }); return; }
    if (data.client && !seesRollout(env.CLIENT_FILES, !!req.user!.isPlatformAdmin)) { res.status(404).json({ error: 'Not found' }); return; }
    await answer(req, res, () => planMany(req.user!.orgId, data));
  };
}
router.get('/', auditPackLimiter, many(send));
router.get('/size', historyLimiter, many(async (req, res, planned) => {
  const plan = await planned();
  if (plan) res.json(await sizeOf(req.user!.orgId, plan));
  else res.status(404).json({ error: 'Not found' });
}));

const asked = z.object({ kind: z.enum(FILING_KINDS), id: z.string().uuid() });
router.get('/:kind/:id', auditPackLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const { success, data } = asked.safeParse(req.params);
  await send(req, res, async () => (success ? planFiling(req.user!.orgId, data.kind, data.id) : null));
});

export default router;
