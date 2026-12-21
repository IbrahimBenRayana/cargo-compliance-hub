/**
 * Air AMS CERT console API (docs/specs/air-ams-native.md, "CERT console").
 * Platform admins only, inside the AIR_AMS_NATIVE rollout (404 otherwise, so
 * the surface does not exist for anyone else). CERT only: see airAmsCert.ts.
 *
 *   POST /preview  build a message, return its lines or the issues
 *   POST /send     build and send it to CBP CERT
 *   GET  /         recent cert messages with CBP's answers
 */
import { Router, Response, NextFunction } from 'express';
import { prisma } from '../config/database.js';
import { authMiddleware, requirePlatformAdmin, AuthRequest } from '../middleware/auth.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { airAmsVisible } from '../services/cbp/nativeAirAms.js';
import { AIR_CERT_ENTITY, buildCertMessage, certMessageSchema, sendCertMessage } from '../services/cbp/airAmsCert.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user?.isPlatformAdmin || !airAmsVisible(true)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
});
router.use(requirePlatformAdmin);

router.post('/preview', (req: AuthRequest, res: Response): void => {
  const parsed = certMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
    return;
  }
  const built = buildCertMessage(parsed.data);
  if ('httpStatus' in built) {
    res.status(built.httpStatus).json(built.body);
    return;
  }
  res.json({ smi: built.smi, awbKey: built.awbKey, lines: built.lines, warnings: built.warnings });
});

router.post('/send', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = certMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
    return;
  }
  const out = await sendCertMessage({ orgId: req.user!.orgId, isPlatformAdmin: !!req.user!.isPlatformAdmin }, parsed.data);
  if (typeof out.body.transmissionId === 'string') {
    writeAuditLog({
      orgId: req.user!.orgId,
      userId: req.user!.id,
      action: 'air_cert.sent',
      entityType: AIR_CERT_ENTITY,
      entityId: out.body.transmissionId,
      newValue: { smi: parsed.data.smi, awbKey: out.body.awbKey, status: out.body.transmissionStatus ?? out.body.code },
      ...getRequestMeta(req),
    });
  }
  res.status(out.httpStatus).json(out.body);
});

router.get('/', async (_req: AuthRequest, res: Response): Promise<void> => {
  const rows = await prisma.cbpTransmission.findMany({
    where: { entityType: AIR_CERT_ENTITY },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      environment: true,
      application: true,
      awbKey: true,
      status: true,
      wireText: true,
      lastError: true,
      createdAt: true,
      respondedAt: true,
      inbound: {
        orderBy: { receivedAt: 'asc' },
        select: { id: true, receivedAt: true, rawText: true, parsed: true },
      },
    },
  });
  res.json({ data: rows });
});

export default router;
