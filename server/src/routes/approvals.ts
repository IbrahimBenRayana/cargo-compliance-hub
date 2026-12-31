/**
 * Approval before a filing goes to CBP: who approves, the queue, and what an
 * approver does with it (docs/specs/filing-approval.md). Asking for one goes
 * through the filing's own send route, with `askApproval`.
 */
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { approve, readHistory, readQueue, readRequest, review, sendBack, withdraw } from '../services/approvals/decisions.js';
import { changeSettings, nameApprover, readTeam, removeApprover, TeamRefusal } from '../services/approvals/team.js';
import { getRequestMeta } from '../services/auditLog.js';
import { seesRollout } from '../services/rollout.js';

const router = Router();
router.use(authMiddleware as never);

const available = (req: AuthRequest) => seesRollout(env.APPROVALS, !!req.user!.isPlatformAdmin);
const by = (req: AuthRequest) => ({ userId: req.user!.id, ...getRequestMeta(req) });
const licenceNumber = z.string().trim().min(1).max(20);

const settingsSchema = z.object({
  scope: z.enum(['OFF', 'ENTRIES', 'ALL']).optional(),
  emergencySend: z.boolean().optional(),
  licenceHolder: z.object({ userId: z.string().uuid(), licenceNumber }).strict().optional(),
}).strict().refine((b) => Object.keys(b).length > 0);
const approverSchema = z.object({ userId: z.string().uuid(), isLicenceHolder: z.boolean().default(false), licenceNumber: licenceNumber.nullable().default(null) }).strict();

/** Does it and answers with how it is then. */
const does = (work: (req: AuthRequest) => Promise<void>, answer: (req: AuthRequest) => Promise<unknown>) => [requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    await work(req);
    res.json(await answer(req));
  } catch (err) {
    if (err instanceof TeamRefusal) res.status(err.httpStatus).json({ error: err.message, code: err.code });
    else next(err);
  }
}] as const;

const team = (req: AuthRequest) => readTeam(req.user!.orgId, req.user!.id, available(req));
const changes = (work: (req: AuthRequest) => Promise<void>) => does(work, team);

router.get('/team', async (req: AuthRequest, res: Response): Promise<void> => { res.json(await team(req)); });
router.patch('/settings', ...changes((req) => changeSettings(req.user!.orgId, by(req), settingsSchema.parse(req.body), available(req))));
router.post('/approvers', ...changes((req) => nameApprover(req.user!.orgId, by(req), approverSchema.parse(req.body))));
router.delete('/approvers/:id', ...changes((req) => removeApprover(req.user!.orgId, by(req), z.string().uuid().parse(req.params.id))));

const idOf = (req: AuthRequest) => z.string().uuid().parse(req.params.id);
const request = (req: AuthRequest) => readRequest(req.user!.orgId, idOf(req));
const noteSchema = z.object({ note: z.string().trim().max(500).default('') }).strict();

router.get('/queue', async (req: AuthRequest, res: Response): Promise<void> => { res.json(await readQueue(req.user!.orgId)); });
router.get('/requests/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const found = await request(req);
  if (found) res.json(found);
  else res.status(404).json({ error: 'Request not found' });
});
/** By the id of the filing. */
router.get('/history/:id', async (req: AuthRequest, res: Response): Promise<void> => { res.json({ data: await readHistory(req.user!.orgId, idOf(req)) }); });
router.post('/requests/:id/approve', ...does((req) => approve(req.user!.orgId, by(req), idOf(req), req.body), request));
router.post('/requests/:id/send-back', ...does((req) => sendBack(req.user!.orgId, by(req), idOf(req), noteSchema.parse(req.body).note), request));
router.post('/requests/:id/withdraw', ...does((req) => withdraw(req.user!.orgId, by(req), idOf(req)), request));
router.post('/requests/:id/review', ...does((req) => review(req.user!.orgId, by(req), idOf(req)), request));

export default router;
