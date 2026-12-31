/**
 * FDA reference data for the wizard (docs/specs/fda-pga.md, Reference data).
 * Read-only, and only FDA's own public codes and wording, except the
 * caller's org's own past product codes.
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { FDA_PRODUCT_CODE_PATTERN } from '../data/fda/productCode.js';
import { describeProductCode, PRODUCT_LIST_READ_AT } from '../data/fda/productCodeList.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { AiRateLimitedError, AiUnavailableError } from '../services/ai.js';
import { getRequestMeta, writeAuditLog } from '../services/auditLog.js';
import { searchProductCodes } from '../services/pga/fda/reference/knownCodeStore.js';
import { knownCodesIn } from '../services/pga/fda/suggest/retrieve.js';
import { suggestProductCode } from '../services/pga/fda/suggest/suggest.js';
import { seesRollout } from '../services/rollout.js';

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

// ── GET /product-codes/:code — one code in FDA's words, and what its two middle letters may be ──
router.get('/product-codes/:code', (req: AuthRequest, res: Response): void => {
  const code = String(req.params.code).toUpperCase();
  if (!FDA_PRODUCT_CODE_PATTERN.test(code)) {
    res.status(400).json({ error: 'Not an FDA product code' });
    return;
  }
  res.set('Cache-Control', 'private, max-age=3600').json({ code, readAt: PRODUCT_LIST_READ_AT, detail: describeProductCode(code) });
});

// ── AI suggestions: staff only until the held-out gate passes (spec, "AI suggestions") ──

const suggestBody = z.object({
  description: z.string().trim().min(2).max(500),
  program: z.string().regex(/^[A-Z]{3}$/),
  processing: z.string().regex(/^[A-Z0-9]{1,4}$/).optional(),
  hts: z.string().regex(/^\d{6,10}$/).optional(),
});

const choiceBody = z.object({
  /** The code the user picked from the chips; null when they picked none of them. */
  chosen: z.string().regex(/^[0-9A-Z-]{7}$/).nullable(),
  shown: z.array(z.string().regex(/^[0-9A-Z-]{7}$/)).max(3),
  model: z.string().max(60),
  version: z.string().max(40),
});

function suggestGate(req: AuthRequest, res: Response): boolean {
  if (req.user && seesRollout(env.FDA_SUGGEST, req.user.isPlatformAdmin)) return true;
  res.status(404).json({ error: 'Not found' });
  return false;
}

// ── POST /product-code-suggestions — chips for one line, or the question that decides it ──
router.post('/product-code-suggestions', async (req: AuthRequest, res: Response): Promise<void> => {
  if (!suggestGate(req, res)) return;
  const parsed = suggestBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
    return;
  }
  try {
    const result = await suggestProductCode(parsed.data, { userId: req.user!.id, knownCodes: (ind) => knownCodesIn(prisma, ind) });
    await writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id, action: 'fda.suggestion.shown', entityType: 'fda_product_code',
      newValue: {
        description: parsed.data.description, program: parsed.data.program, status: result.status,
        chips: result.chips.map((c) => ({ code: c.code, confidence: c.confidence })), intendedUse: result.intendedUse?.code ?? null,
        questions: result.questions.map((q) => q.code), model: result.model, verifyModel: result.verifyModel, version: result.version,
      },
      ...getRequestMeta(req),
    });
    const { candidates: _candidates, ...shown } = result;
    res.set('Cache-Control', 'private, no-store').json(shown);
  } catch (err) {
    if (err instanceof AiRateLimitedError) {
      res.status(429).json({ error: 'Daily suggestion limit reached. Search or type the code instead.' });
      return;
    }
    if (err instanceof AiUnavailableError) {
      res.status(503).json({ error: 'Suggestions are unavailable. Search or type the code instead.' });
      return;
    }
    throw err;
  }
});

// ── POST /product-code-suggestions/choice — what the user did with the chips ──
router.post('/product-code-suggestions/choice', async (req: AuthRequest, res: Response): Promise<void> => {
  if (!suggestGate(req, res)) return;
  const parsed = choiceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
    return;
  }
  await writeAuditLog({
    orgId: req.user!.orgId, userId: req.user!.id,
    action: parsed.data.chosen && parsed.data.shown.includes(parsed.data.chosen) ? 'fda.suggestion.accepted' : 'fda.suggestion.rejected',
    entityType: 'fda_product_code', newValue: { ...parsed.data, source: 'ai' }, ...getRequestMeta(req),
  });
  res.json({ ok: true });
});

export default router;
