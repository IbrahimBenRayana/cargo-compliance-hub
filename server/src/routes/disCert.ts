/**
 * DIS certification card (docs/specs/dis.md, "Certification"). Platform admins
 * inside the DIS_NATIVE rollout only; everyone else gets a 404, so it does not
 * exist for them. What it may send, and where: services/dis/cert.ts.
 *
 *   GET  /         the tests, whether they can be sent, and what was sent
 *   POST /preview  the message a test would send
 *   POST /send     send it to CBP's test system
 */
import { Router, Response, NextFunction } from 'express';
import { authMiddleware, requirePlatformAdmin, AuthRequest } from '../middleware/auth.js';
import { ccApiLimiter } from '../middleware/rateLimiter.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { DIS_ENTITY } from '../services/dis/answers.js';
import { certTestSchema, listTests, previewTest, sendRefusal, sendTest, sentTests, type CertTestRequest } from '../services/dis/cert.js';
import { disVisible } from '../services/dis/outcome.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user?.isPlatformAdmin || !disVisible(true)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
});
router.use(requirePlatformAdmin);

function parse(req: AuthRequest, res: Response): CertTestRequest | null {
  const parsed = certTestSchema.safeParse(req.body);
  if (parsed.success) return parsed.data;
  res.status(400).json({ error: 'Something in the form is not right.', issues: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
  return null;
}

router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  res.json({ tests: listTests(), cannotSend: sendRefusal()?.body.error ?? null, sent: await sentTests(req.user!.orgId) });
});

router.post('/preview', async (req: AuthRequest, res: Response): Promise<void> => {
  const request = parse(req, res);
  if (!request) return;
  const out = await previewTest(req.user!, request);
  res.status(out.httpStatus).json(out.body);
});

// As for every other send.
router.post('/send', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const request = parse(req, res);
  if (!request) return;
  const out = await sendTest(req.user!, request);
  if (typeof out.body.submissionId === 'string') {
    writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id, action: 'dis_cert.sent', entityType: DIS_ENTITY, entityId: out.body.submissionId,
      newValue: { test: request.test, transmissionId: out.body.transmissionId as string, status: out.body.status as string }, ...getRequestMeta(req),
    });
  }
  res.status(out.httpStatus).json(out.body);
});

export default router;
