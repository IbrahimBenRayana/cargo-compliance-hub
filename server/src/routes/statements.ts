/**
 * CBP statements, read only (docs/specs/cbp-ach.md, task 4). Only while
 * CBP_STATEMENTS lets this user; otherwise these answer 404. A customer
 * reads only the statements assigned to its org, in the environment this
 * server is connected to. Staff read every statement on the CBP traffic
 * console (cbpTraffic.ts), whatever the switch says.
 */
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { seesRollout } from '../services/rollout.js';
import { inboundEnvironment } from '../services/cbp/inboundJob.js';
import { listStatements, readStatement, statementLinesOfEntry } from '../services/cbp/statementsView.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction): void => {
  if (seesRollout(env.CBP_STATEMENTS, !!req.user?.isPlatformAdmin)) next();
  else res.status(404).json({ error: 'Not found' });
});

const uuid = z.string().uuid();

router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  res.json({ statements: await listStatements(req.user!.orgId, inboundEnvironment()) });
});

router.get('/entry/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = uuid.safeParse(req.params.id);
  res.json({ lines: id.success ? await statementLinesOfEntry(req.user!.orgId, inboundEnvironment(), id.data) : [] });
});

router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = uuid.safeParse(req.params.id);
  const statement = id.success ? await readStatement(req.user!.orgId, inboundEnvironment(), id.data) : null;
  if (statement) res.json({ statement });
  else res.status(404).json({ error: 'Statement not found' });
});

export default router;
