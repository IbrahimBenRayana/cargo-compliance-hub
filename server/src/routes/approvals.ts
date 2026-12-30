/** Approval before a filing goes to CBP: who approves (docs/specs/filing-approval.md). */
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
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

/** Does the change and answers with how it is now. */
const changes = (work: (req: AuthRequest) => Promise<void>) => [requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    await work(req);
    res.json(await readTeam(req.user!.orgId, req.user!.id, available(req)));
  } catch (err) {
    if (err instanceof TeamRefusal) res.status(err.httpStatus).json({ error: err.message, code: err.code });
    else next(err);
  }
}] as const;

router.get('/team', async (req: AuthRequest, res: Response): Promise<void> => {
  res.json(await readTeam(req.user!.orgId, req.user!.id, available(req)));
});
router.patch('/settings', ...changes((req) => changeSettings(req.user!.orgId, by(req), settingsSchema.parse(req.body), available(req))));
router.post('/approvers', ...changes((req) => nameApprover(req.user!.orgId, by(req), approverSchema.parse(req.body))));
router.delete('/approvers/:id', ...changes((req) => removeApprover(req.user!.orgId, by(req), z.string().uuid().parse(req.params.id))));

export default router;
