/**
 * Documents of an entry, to CBP (docs/specs/dis.md, "In the app"). For who is
 * inside the DIS_NATIVE rollout; for everyone else it does not exist.
 *
 *   GET  /:entryId          what the form needs, and what was sent
 *   POST /:entryId/preview  what CBP would see, or why it cannot go
 *   POST /:entryId/send     send it, or ask for approval
 */
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { CAPABILITIES } from '../config/plans.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { ccApiLimiter } from '../middleware/rateLimiter.js';
import { requireCapability } from '../middleware/requireCapability.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { entrySendSchema, previewDocument, readEntryDocuments, sendDocument, type EntrySendRequest } from '../services/dis/entry.js';
import { disVisible, type Outcome } from '../services/dis/outcome.js';
import { sendAsOf } from './sendAs.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction) => {
  if (disVisible(!!req.user?.isPlatformAdmin)) next();
  else res.status(404).json({ error: 'Not found' });
});
router.use(requireCapability(CAPABILITIES.ABI_ENTRY));
router.param('entryId', (_req, res, next, id) => {
  if (z.string().uuid().safeParse(id).success) next();
  else res.status(404).json({ error: 'Entry not found.' });
});

const reply = (res: Response, out: Outcome) => { res.status(out.httpStatus).json(out.body); };
function parse(req: AuthRequest, res: Response): EntrySendRequest | null {
  const parsed = entrySendSchema.safeParse(req.body);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
  res.status(400).json({ code: 'INVALID', error: issues[0]?.message ?? 'Something in the form is not right.', issues });
  return null;
}

router.get('/:entryId', async (req: AuthRequest, res: Response): Promise<void> => {
  reply(res, await readEntryDocuments(req.user!.orgId, String(req.params.entryId)));
});

router.post('/:entryId/preview', async (req: AuthRequest, res: Response): Promise<void> => {
  const request = parse(req, res);
  if (request) reply(res, await previewDocument(req.user!, String(req.params.entryId), request));
});

router.post('/:entryId/send', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const request = parse(req, res);
  if (request) reply(res, await sendDocument(req.user!, String(req.params.entryId), request, sendAsOf(req)));
});

export default router;
