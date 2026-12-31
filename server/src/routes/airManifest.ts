/**
 * ACE Air Manifest house air waybills (docs/specs/air-ams-native.md).
 *
 * Two gates, in order. AIR_AMS_NATIVE is the outer switch: every route
 * answers 404 to anyone the rollout does not include, so the surface does
 * not exist for them. Inside it, the org's plan must carry AIR_MANIFEST
 * (402/403 from requireCapability, like the other filing types).
 *
 * The stored `payload` is the engine's HouseWaybillInput without the AWB
 * keys; the engine's builders are the single source of validation truth,
 * so GET /:id returns the wire preview or the issues that block it.
 *
 * Sending goes through services/cbp/nativeAirAms on our own engine and air
 * queue pair; the bill's status then follows CBP's answers only.
 */
import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireCapability } from '../middleware/requireCapability.js';
import { CAPABILITIES } from '../config/plans.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { editRecord, isStale, STALE } from '../services/editRecord.js';
import { actorOf, record } from '../services/history/record.js';
import { deleteDraft, WAS_SENT } from '../services/deleteDraft.js';
import { AWB_PREFIX, AWB_SERIAL, normaliseHawb } from '../abi-engine/airAms/awb.js';
import { allowedHouseActions, type HouseAction, type HouseState, type HouseStatus } from '../abi-engine/airAms/status.js';
import { airAmsVisible, buildForAction, transmitAirHouse } from '../services/cbp/nativeAirAms.js';
import { sendAsOf } from './sendAs.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction) => {
  if (!airAmsVisible(!!req.user?.isPlatformAdmin)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
});
// Inside the rollout, the org's plan must include air filing (admin-assigned plans).
router.use(requireCapability(CAPABILITIES.AIR_MANIFEST));

// A draft may be saved half-keyed: required parties and fields are the engine's call.
const party = z.object({
  name: z.string().max(200).default(''),
  street: z.string().max(200).optional(),
  city: z.string().max(100).default(''),
  state: z.string().max(10).optional(),
  country: z.string().max(2).default(''),
  postal: z.string().max(20).optional(),
  phone: z.string().max(30).optional(),
});

const transfer = z.union([
  z.object({ cancel: z.literal(true) }),
  z.object({
    cancel: z.literal(false).optional(),
    destination: z.string().max(5),
    type: z.enum(['D', 'I', 'R']),
    onwardCarrier: z.string().max(5).optional(),
    bondedCarrierId: z.string().max(15).optional(),
    premises: z.string().max(10).optional(),
    inbondNumber: z.string().max(12).optional(),
  }),
]);

/** Shape only; the engine's builders do the CBP-rule checks and report them as issues. */
const payloadSchema = z.object({
  trackingId: z.string().max(20).optional(),
  originAirport: z.string().max(5).default(''),
  pieces: z.coerce.number().int().min(0).max(9999).default(0),
  weightCode: z.enum(['K', 'L']).default('K'),
  weight: z.union([z.string().max(12), z.number()]).default(''),
  description: z.string().max(1000).default(''),
  shipper: party.optional(),
  consignee: party.optional(),
  transfer: transfer.optional(),
  shipmentDescription: z
    .object({
      originCountry: z.string().max(2).optional(),
      value: z.union([z.string().max(15), z.number()]).optional(),
      currency: z.string().max(3).optional(),
      hts: z.array(z.string().max(12)).max(10).optional(),
    })
    .optional(),
  fda: z.boolean().optional(),
});

const awbSchema = z.object({
  mawbPrefix: z.string().transform((s) => s.trim().toUpperCase()).refine((s) => AWB_PREFIX.test(s), 'Master AWB prefix is 3 characters (e.g. 999 or an airline code).'),
  mawbSerial: z.string().transform((s) => s.replace(/[\s-]/g, '')).refine((s) => AWB_SERIAL.test(s), 'Master AWB serial is 8 digits.'),
  hawbNumber: z
    .string()
    .transform(normaliseHawb)
    .refine((s) => s.length >= 1 && s.length <= 12, 'House AWB number is 1 to 12 letters or digits.')
    .refine((s) => s !== 'M', 'A house AWB number cannot be "M".'),
});

const createSchema = awbSchema.extend({ payload: payloadSchema });
const updateSchema = awbSchema.partial().extend({ payload: payloadSchema.optional() });

const sendSchema = z.object({
  action: z.enum(['FRI', 'FRC', 'FRX', 'FSQ']),
  amendment: z.object({ code: z.string().max(2), explanation: z.string().max(60).optional() }).optional(),
  fsqCode: z.string().max(2).optional(),
});

const EDITABLE = new Set<string>(['DRAFT', 'REJECTED', 'SENT', 'WARNINGS', 'ON_FILE']);

type Bill = NonNullable<Awaited<ReturnType<typeof prisma.airHouseWaybill.findFirst>>>;

function stateOf(bill: Bill): HouseState {
  return { status: bill.status as HouseStatus, aceRecord: bill.aceRecord, lastAction: (bill.lastAction as HouseState['lastAction']) ?? null };
}

/** The report the bill would send next (FRI until ACE holds a record, then FRC), as a preview. */
function previewOf(bill: Bill) {
  const action: HouseAction = bill.aceRecord ? 'FRC' : 'FRI';
  const built = buildForAction(bill, action, { amendment: { code: '01' } });
  if ('httpStatus' in built) return { action, lines: null, issues: (built.body.issues as unknown[]) ?? [], warnings: [] };
  return { action, lines: built.lines, issues: [], warnings: built.warnings };
}

function zodIssues(err: z.ZodError) {
  return err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
}

async function audit(req: AuthRequest, action: string, entityId: string, newValue?: Record<string, unknown>) {
  await writeAuditLog({
    orgId: req.user!.orgId,
    userId: req.user!.id,
    action,
    entityType: 'air_house_waybill',
    entityId,
    newValue,
    ...getRequestMeta(req),
  });
}

const isDuplicate = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
const DUPLICATE = { error: 'This master and house AWB pair already exists for your organization.', code: 'AIR_AMS_DUPLICATE' };

// ─── GET / ────────────────────────────────────────────────
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toUpperCase().replace(/[\s-]/g, '') : '';
  const bills = await prisma.airHouseWaybill.findMany({
    where: {
      orgId: req.user!.orgId,
      ...(status ? { status } : {}),
      ...(search
        ? { OR: [{ hawbNumber: { contains: search } }, { mawbSerial: { contains: search } }] }
        : {}),
    },
    orderBy: { updatedAt: 'desc' },
    take: 200,
    select: {
      id: true, mawbPrefix: true, mawbSerial: true, hawbNumber: true, status: true, aceRecord: true,
      lastAction: true, lastDisposition: true, sentAt: true, updatedAt: true, createdAt: true,
    },
  });
  res.json({ data: bills });
});

// ─── POST / ───────────────────────────────────────────────
router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid house air waybill', issues: zodIssues(parsed.error) });
    return;
  }
  const { payload, ...awb } = parsed.data;
  try {
    const bill = await prisma.$transaction(async (tx) => {
      const made = await tx.airHouseWaybill.create({
        data: { ...awb, orgId: req.user!.orgId, createdById: req.user!.id, payload: payload as Prisma.InputJsonValue },
      });
      await record(tx, actorOf(req), { action: 'air_hawb.created', entityType: 'air_house_waybill', entityId: made.id });
      return made;
    });
    res.status(201).json({ data: bill });
  } catch (err) {
    if (isDuplicate(err)) {
      res.status(409).json(DUPLICATE);
      return;
    }
    throw err;
  }
});

// ─── GET /:id ── bill, events, allowed actions and wire preview ──
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const bill = await prisma.airHouseWaybill.findFirst({
    where: { id: String(req.params.id), orgId: req.user!.orgId },
    include: { events: { orderBy: { createdAt: 'desc' }, take: 100 } },
  });
  if (!bill) {
    res.status(404).json({ error: 'House air waybill not found.' });
    return;
  }
  res.json({ data: bill, allowedActions: allowedHouseActions(stateOf(bill)), preview: previewOf(bill) });
});

// ─── PATCH /:id ── edit the keyed data ────────────────────
// The AWB pair is fixed once ACE holds a record: a new pair is a new bill.
router.patch('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid house air waybill', issues: zodIssues(parsed.error) });
    return;
  }
  const bill = await prisma.airHouseWaybill.findFirst({ where: { id: String(req.params.id), orgId: req.user!.orgId } });
  if (!bill) {
    res.status(404).json({ error: 'House air waybill not found.' });
    return;
  }
  if (!EDITABLE.has(bill.status)) {
    res.status(409).json({ error: `This bill cannot be edited while it is ${bill.status}.`, code: 'AIR_AMS_ACTION_NOT_ALLOWED' });
    return;
  }
  if (isStale(req.body, bill)) {
    res.status(409).json(STALE);
    return;
  }
  const { payload, ...awb } = parsed.data;
  const changesKey = Object.entries(awb).some(([k, v]) => v !== undefined && v !== bill[k as keyof typeof awb]);
  if (changesKey && bill.aceRecord) {
    res.status(409).json({ error: 'The AWB numbers cannot change once CBP holds the record; cancel it and file a new bill.', code: 'AIR_AMS_KEY_LOCKED' });
    return;
  }
  try {
    // Only an unchanged row is written, so an edit never lands on a bill mid-send.
    const updated = await editRecord('air_house_waybills', bill.id, actorOf(req), req.body, (db) => db.airHouseWaybill.updateMany({
      where: { id: bill.id, status: bill.status, version: bill.version },
      data: { ...awb, ...(payload ? { payload: payload as Prisma.InputJsonValue } : {}) },
    }));
    if (updated.count === 0) {
      res.status(409).json({ error: 'This bill changed while saving; reload and try again.', code: 'AIR_AMS_CONFLICT' });
      return;
    }
  } catch (err) {
    if (isDuplicate(err)) {
      res.status(409).json(DUPLICATE);
      return;
    }
    throw err;
  }
  const fresh = await prisma.airHouseWaybill.findFirst({ where: { id: bill.id, orgId: req.user!.orgId } });
  res.json({ data: fresh, allowedActions: allowedHouseActions(stateOf(fresh!)), preview: previewOf(fresh!) });
});

// ─── DELETE /:id ── drafts only; anything CBP saw is cancelled with FRX ──
router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await deleteDraft('air_house_waybill', String(req.params.id), actorOf(req));
  if (outcome === 'not_found') res.status(404).json({ error: 'Air waybill not found' });
  else if (outcome === 'not_a_draft') res.status(409).json({ error: 'Only an unsent draft can be deleted; cancel a filed bill instead.', code: 'AIR_AMS_ACTION_NOT_ALLOWED' });
  else if (outcome === 'was_sent') res.status(409).json(WAS_SENT);
  else res.json({ deleted: true });
});

// ─── POST /:id/send ── FRI | FRC | FRX | FSQ ───────────────
router.post('/:id/send', requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid send request', issues: zodIssues(parsed.error) });
    return;
  }
  const out = await transmitAirHouse(
    { waybillId: String(req.params.id), orgId: req.user!.orgId, userId: req.user!.id, isPlatformAdmin: !!req.user!.isPlatformAdmin, opened: req.body, sendAs: sendAsOf(req) },
    parsed.data.action,
    { amendment: parsed.data.amendment, fsqCode: parsed.data.fsqCode },
  );
  await audit(req, `air_hawb.${parsed.data.action.toLowerCase()}_sent`, String(req.params.id), { httpStatus: out.httpStatus });
  res.status(out.httpStatus).json(out.body);
});

export default router;
