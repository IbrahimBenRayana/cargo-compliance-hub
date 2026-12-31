/**
 * In-bond (7512) filings — native QP/WP via the abi-engine.
 *
 * The stored `payload` is the engine's InbondAddInput (without `kind`);
 * `POST /:id/build` runs it through buildInbond, which is the single
 * source of validation truth (the engine's fail() issues come back as
 * structured 422s). Lifecycle events (arrive/export/transfer/divert)
 * build their WP wire preview the same way.
 *
 * Native transmission (docs/specs/native-inbond.md): with INBOND_NATIVE on
 * for the caller, /transmit, /cancel and /events/:eventId/transmit send to
 * CBP through services/cbp/nativeInbond, and the filing's status follows
 * CBP's verdict only. With it off, nothing reaches CBP and recorded events
 * keep their old local status change.
 */
import { Router, Response, type NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { authMiddleware, requireRole, AuthRequest } from '../middleware/auth.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireCapability } from '../middleware/requireCapability.js';
import { CAPABILITIES } from '../config/plans.js';
import type { Prisma } from '@prisma/client';
import {
  buildInbond,
  buildInbondEvent,
  type InbondAddInput,
  type InbondEventInput,
} from '../abi-engine/index.js';
import { eventClock } from '../abi-engine/inbond/eventClock.js';
import { RecordCodecError } from '../abi-engine/records/codec.js';
import { env } from '../config/env.js';
import logger from '../config/logger.js';
import { chosenClient } from '../schemas/filing.js';
import { notOurs } from '../services/clients/clients.js';
import { editRecord, isStale, STALE } from '../services/editRecord.js';
import { changesBetween } from '../services/history/changes.js';
import { actorOf, record } from '../services/history/record.js';
import { deleteDraft, WAS_SENT } from '../services/deleteDraft.js';
import { seesRollout } from '../services/rollout.js';
import { addBillsAsSent, transmitInbondAdd, transmitInbondDelete, transmitInbondEvent } from '../services/cbp/nativeInbond.js';
import { renderForm7512 } from '../services/form7512.js';
import { form7512Args, WITH_FORM_NAMES } from '../services/inbondForm7512.js';
import { contentDispositionAttachment } from '../utils/httpHeaders.js';
import { DEADLINE_FIELDS, shownDeadline } from '../services/cbp/inbondDeadline.js';
import { addPermissionFile, missingPermission, permissionFor, permissionSchema, removePermission, removePermissionFile, savePermission, takePermissionFile } from '../services/cbp/bondPermission.js';
import { canReopenInbond, INBOND_EDITABLE_STATUSES } from '../services/cbp/inbondLifecycle.js';
import type { Answer } from '../services/clients/clients.js';
import { sendFile, takeFile } from './recordFiles.js';
import { sendAsOf } from './sendAs.js';

const router = Router();
router.use(authMiddleware);
router.use(requireCapability(CAPABILITIES.IN_BOND));

const ENTRY_TYPES = new Set(['61', '62', '63']);
const EDITABLE_STATUSES = INBOND_EDITABLE_STATUSES;

const nativeFor = (req: AuthRequest) => seesRollout(env.INBOND_NATIVE, !!req.user?.isPlatformAdmin);

function issuesFrom(err: unknown) {
  if (err instanceof RecordCodecError) {
    return err.issues.map((i) => ({ field: `${i.record}.${i.field}`, message: i.message }));
  }
  return null;
}

/** Denormalized list/search fields derived from the payload. */
function denorm(payload: Record<string, unknown>) {
  const bills = Array.isArray(payload.bills) ? (payload.bills as Record<string, unknown>[]) : [];
  const first = bills[0] ?? {};
  return {
    carrierCode:
      typeof payload.carrierCode === 'string'
        ? payload.carrierCode.slice(0, 4)
        : typeof payload.inBondCarrierCode === 'string'
          ? (payload.inBondCarrierCode as string).slice(0, 4)
          : null,
    portOfDestination:
      typeof payload.usPortOfDestination === 'string' ? payload.usPortOfDestination.slice(0, 4) : null,
    primaryBill:
      typeof first.issuerCode === 'string' && typeof first.billNumber === 'string'
        ? `${first.issuerCode}${first.billNumber}`.slice(0, 30)
        : null,
    inbondNumber: typeof payload.inBondNumber === 'string' ? payload.inBondNumber.slice(0, 12) : null,
  };
}

// ─── GET / ────────────────────────────────────────────────
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const filings = await prisma.inbondFiling.findMany({
    where: {
      orgId: req.user!.orgId,
      ...(status ? { status } : {}),
      ...(search
        ? {
            OR: [
              { inbondNumber: { contains: search, mode: 'insensitive' } },
              { primaryBill: { contains: search, mode: 'insensitive' } },
              { carrierCode: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    orderBy: { updatedAt: 'desc' },
    take: 200,
    select: {
      ...DEADLINE_FIELDS, id: true, inbondNumber: true, carrierCode: true,
      portOfDestination: true, primaryBill: true, createdAt: true, updatedAt: true,
      _count: { select: { events: true } },
    },
  });
  const now = new Date();
  res.json({
    filings: filings.map(({ payload, events, history, cbpState, acceptedAt, ...row }) => ({
      ...row, deadline: shownDeadline({ payload, events, history, cbpState, acceptedAt, status: row.status, entryType: row.entryType }, now),
    })),
  });
});

const createSchema = z.object({
  entryType: z.enum(['61', '62', '63']),
  payload: z.record(z.string(), z.unknown()).default({}),
  ...chosenClient,
});

// ─── POST / ───────────────────────────────────────────────
router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const { clientId } = parsed.data;
  const refused = await notOurs(prisma, req.user!.orgId, clientId);
  if (refused) {
    res.status(refused.status).json(refused.body);
    return;
  }
  const payload = { ...parsed.data.payload, entryType: parsed.data.entryType };
  const filing = await prisma.$transaction(async (tx) => {
    const made = await tx.inbondFiling.create({
      data: {
        orgId: req.user!.orgId,
        createdById: req.user!.id,
        entryType: parsed.data.entryType,
        clientId,
        payload: JSON.parse(JSON.stringify(payload)),
        ...denorm(payload),
      },
    });
    await record(tx, actorOf(req), { action: 'inbond.created', entityType: 'inbond_filing', entityId: made.id });
    return made;
  });
  res.status(201).json({ filing });
});

// ─── GET /:id ─────────────────────────────────────────────
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.inbondFiling.findFirst({
    where: { id: String(req.params.id), orgId: req.user!.orgId },
    include: {
      events: { orderBy: { occurredAt: 'desc' } },
      history: { orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, status: true, message: true, createdAt: true } },
    },
  });
  if (!filing) {
    res.status(404).json({ error: 'In-bond filing not found' });
    return;
  }
  const first = await prisma.inbondStatusHistory.findMany({ ...DEADLINE_FIELDS.history, where: { filingId: filing.id, ...DEADLINE_FIELDS.history.where } });
  const bondPermission = await permissionFor(filing.orgId, filing.payload);
  res.json({ filing, deadline: shownDeadline({ ...filing, history: first }, new Date()), bondPermission, nativeEnabled: nativeFor(req) });
});

// ─── GET /:id/pdf: CBP Form 7512 ──────────────────────────
router.get('/:id/pdf', async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.inbondFiling.findFirst({ where: { id: String(req.params.id), orgId: req.user!.orgId }, include: WITH_FORM_NAMES });
  if (!filing) {
    res.status(404).json({ error: 'In-bond filing not found' });
    return;
  }
  if (filing.status === 'CANCELLED') {
    res.status(409).json({ error: 'This in-bond was cancelled, so there is no 7512 for it.' });
    return;
  }
  try {
    const pdf = await renderForm7512(await form7512Args(filing, req.user!.role));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDispositionAttachment(`7512-${(filing.inbondNumber ?? filing.id.slice(0, 8)).replace(/[^A-Za-z0-9-]/g, '')}.pdf`));
    res.send(pdf);
  } catch (err) {
    logger.error({ err, filingId: filing.id }, '[Inbond] Form 7512 could not be made');
    res.status(500).json({ error: 'Failed to make the 7512' });
  }
});

// ─── Permission to use the bonded carrier's bond ──────────
// Everyone reads it; a viewer changes and downloads nothing, and only an admin removes.
const canEdit = requireRole('operator', 'admin', 'owner');
const isAdmin = requireRole('admin', 'owner');
for (const name of ['permissionId', 'fileId']) {
  router.param(name, (_req, res: Response, next: NextFunction, id) => {
    if (z.string().uuid().safeParse(id).success) return next();
    res.status(404).json({ error: name === 'fileId' ? 'File not found' : 'Permission not found' });
  });
}
const send = (res: Response, { httpStatus, body }: Answer) => { res.status(httpStatus).json(body); };
const permissionAt = (req: AuthRequest) => [String(req.params.id), String(req.params.permissionId)] as const;
const permissionBody = z.object({ version: z.number().int(), editor: z.string().uuid().optional(), carrierId: z.string().max(40), permissionId: z.string().uuid().optional(), permission: permissionSchema });

router.put('/:id/permission', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = permissionBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    res.status(422).json({ error: issues[0].message, code: 'INVALID', issues });
    return;
  }
  const { permission, ...opened } = parsed.data;
  send(res, await savePermission(actorOf(req), String(req.params.id), opened, permission));
});
router.delete('/:id/permission/:permissionId', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await removePermission(actorOf(req), ...permissionAt(req)));
});
router.post('/:id/permission/:permissionId/files', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await takeFile(req, res, () => missingPermission(req.user!.orgId, ...permissionAt(req)), (file) => addPermissionFile(actorOf(req), ...permissionAt(req), file)));
});
router.get('/:id/permission/:permissionId/files/:fileId', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  sendFile(res, await takePermissionFile(actorOf(req), ...permissionAt(req), String(req.params.fileId)));
});
router.delete('/:id/permission/:permissionId/files/:fileId', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await removePermissionFile(actorOf(req), ...permissionAt(req), String(req.params.fileId)));
});

const updateSchema = z.object({
  entryType: z.enum(['61', '62', '63']).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  ...chosenClient,
});

// ─── PATCH /:id ───────────────────────────────────────────
router.patch('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const where = { id: String(req.params.id), orgId: req.user!.orgId };
  const saved = await editRecord('inbond_filings', where.id, actorOf(req), req.body, async (db) => {
    const existing = await db.inbondFiling.findFirst({ where });
    if (!existing) {
      return { status: 404, body: { error: 'In-bond filing not found' } };
    }
    if (!EDITABLE_STATUSES.has(existing.status)) {
      return { status: 409, body: { error: `A filing in status ${existing.status} can no longer be edited` } };
    }
    if (isStale(req.body, existing)) {
      return { status: 409, body: STALE };
    }
    const refused = await notOurs(db, req.user!.orgId, parsed.data.clientId);
    if (refused) return refused;
    const entryType = parsed.data.entryType ?? existing.entryType;
    if (!ENTRY_TYPES.has(entryType)) {
      return { status: 400, body: { error: 'Invalid entry type' } };
    }
    const payload = parsed.data.payload
      ? { ...parsed.data.payload, entryType }
      : { ...(existing.payload as Record<string, unknown>), entryType };
    const filing = await db.inbondFiling.update({
      where: { id: existing.id },
      data: {
        entryType,
        clientId: parsed.data.clientId,
        payload: JSON.parse(JSON.stringify(payload)),
        // Any edit sends it back to draft until rebuilt.
        status: 'DRAFT',
        wireText: null,
        ...denorm(payload),
      },
    });
    await clientSet(db, req, existing, filing);
    return { status: 200, body: { filing } };
  });
  res.status(saved.status).json(saved.body);
});

/** Whose it is stands on no form: the history of changes says who chose it. */
async function clientSet(db: Prisma.TransactionClient, req: AuthRequest, before: { clientId: string | null }, { id, clientId }: { id: string; clientId: string | null }) {
  if (clientId === before.clientId) return;
  await record(db, actorOf(req), { action: 'inbond.client_set', entityType: 'inbond_filing', entityId: id, changes: changesBetween({ client_id: before.clientId }, { client_id: clientId }) });
}

// ─── PUT /:id/client ──────────────────────────────────────
// Also after it was sent: CBP does not get it, so what was built stays as it is.
router.put('/:id/client', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = z.object({ clientId: z.string().uuid().nullable(), editor: z.string().optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const where = { id: String(req.params.id), orgId: req.user!.orgId };
  const saved = await editRecord('inbond_filings', where.id, actorOf(req), req.body, async (db) => {
    const existing = await db.inbondFiling.findFirst({ where });
    if (!existing) return { status: 404, body: { error: 'In-bond filing not found' } };
    const refused = await notOurs(db, where.orgId, parsed.data.clientId);
    if (refused) return refused;
    const filing = await db.inbondFiling.update({ where: { id: existing.id }, data: { clientId: parsed.data.clientId } });
    await clientSet(db, req, existing, filing);
    return { status: 200, body: { filing } };
  });
  res.status(saved.status).json(saved.body);
});

// ─── DELETE /:id ──────────────────────────────────────────
router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await deleteDraft('inbond_filing', String(req.params.id), actorOf(req));
  if (outcome === 'not_found') res.status(404).json({ error: 'In-bond filing not found' });
  else if (outcome === 'not_a_draft') res.status(409).json({ error: 'Only a draft in-bond can be deleted.' });
  else if (outcome === 'was_sent') res.status(409).json(WAS_SENT);
  else res.json({ success: true });
});

// ─── POST /:id/build ──────────────────────────────────────
// Run the payload through the engine: on success store the wire text and
// mark READY; on engine rejection return the structured issues (422).
// With native sending on, the bills go through addBillsAsSent first, so the
// stored preview carries our own notify party exactly as the send will.
router.post('/:id/build', async (req: AuthRequest, res: Response): Promise<void> => {
  const existing = await prisma.inbondFiling.findFirst({
    where: { id: String(req.params.id), orgId: req.user!.orgId },
  });
  if (!existing) {
    res.status(404).json({ error: 'In-bond filing not found' });
    return;
  }
  if (!EDITABLE_STATUSES.has(existing.status) || existing.pendingAction) {
    res.status(409).json({ error: `A filing in status ${existing.status} cannot be rebuilt` });
    return;
  }
  try {
    const input = { kind: 'add', ...(existing.payload as object) } as InbondAddInput;
    if (nativeFor(req)) {
      const asSent = await addBillsAsSent(req.user!.orgId, input.bills ?? []);
      if (!asSent.ok) {
        res.status(422).json({
          error: 'The filing is not yet valid for transmission',
          issues: [{ field: 'bills.secondaryNotifyParties', message: asSent.message }],
        });
        return;
      }
      input.bills = asSent.bills;
    }
    const lines = buildInbond(input);
    // Only what was built is ready: an edit or a send meanwhile wins.
    const { count } = await prisma.inbondFiling.updateMany({
      where: { id: existing.id, version: existing.version, status: existing.status, pendingAction: null },
      data: { status: 'READY', wireText: lines.join('\n'), ...denorm(existing.payload as Record<string, unknown>) },
    });
    if (count === 0) {
      res.status(409).json(STALE);
      return;
    }
    const filing = await prisma.inbondFiling.findUnique({ where: { id: existing.id } });
    res.json({ filing, wireLines: lines });
  } catch (err) {
    const issues = issuesFrom(err);
    if (issues) {
      res.status(422).json({ error: 'The filing is not yet valid for transmission', issues });
      return;
    }
    throw err;
  }
});

const eventSchema = z.object({
  action: z.enum(['1', '2', '3', '5', '6', '7', 'A', 'Z']),
  occurredAt: z.string().datetime(),
  payload: z.record(z.string(), z.unknown()).default({}),
});

// Filing status transitions implied by a recorded event.
const EVENT_STATUS: Record<string, string> = {
  '1': 'ARRIVED', '2': 'ARRIVED', '3': 'ARRIVED',
  '5': 'EXPORTED', '6': 'EXPORTED', '7': 'EXPORTED',
};

// ─── POST /:id/events ─────────────────────────────────────
router.post('/:id/events', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const existing = await prisma.inbondFiling.findFirst({
    where: { id: String(req.params.id), orgId: req.user!.orgId },
  });
  if (!existing) {
    res.status(404).json({ error: 'In-bond filing not found' });
    return;
  }
  try {
    const occurred = new Date(parsed.data.occurredAt);
    const input = {
      action: parsed.data.action,
      entryType: existing.entryType,
      ...eventClock(occurred),
      inBondNumber: existing.inbondNumber ?? undefined,
      ...parsed.data.payload,
    } as unknown as InbondEventInput;
    const lines = buildInbondEvent(input);
    // Native on: the event is only recorded; CBP's verdict moves the filing.
    const legacyStatusChange = !nativeFor(req) && EVENT_STATUS[parsed.data.action];
    const event = await prisma.$transaction(async (tx) => {
      const made = await tx.inbondEvent.create({
        data: {
          filingId: existing.id,
          action: parsed.data.action,
          payload: JSON.parse(JSON.stringify(parsed.data.payload)),
          wireText: lines.join('\n'),
          occurredAt: occurred,
          status: 'RECORDED',
        },
      });
      if (legacyStatusChange) await tx.inbondFiling.update({ where: { id: existing.id }, data: { status: EVENT_STATUS[parsed.data.action] } });
      await record(tx, actorOf(req), { action: 'inbond.event_recorded', entityType: 'inbond_filing', entityId: existing.id, details: { eventId: made.id, event: made.action, occurredAt: occurred.toISOString() } });
      return made;
    });
    res.status(201).json({ event, wireLines: lines });
  } catch (err) {
    const issues = issuesFrom(err);
    if (issues) {
      res.status(422).json({ error: 'The event is not valid for this in-bond', issues });
      return;
    }
    throw err;
  }
});

// ─── Native transmission ──────────────────────────────────
const caller = (req: AuthRequest) => ({
  filingId: String(req.params.id),
  orgId: req.user!.orgId,
  userId: req.user!.id,
  isPlatformAdmin: !!req.user!.isPlatformAdmin,
  sendAs: sendAsOf(req),
});

// ─── POST /:id/transmit ── send the in-bond (QP add) ──────
router.post('/:id/transmit', requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const out = await transmitInbondAdd({ ...caller(req), opened: req.body });
  res.status(out.httpStatus).json(out.body);
});

// ─── POST /:id/cancel ── QP delete; CANCELLED only when CBP accepts ──
router.post('/:id/cancel', requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const out = await transmitInbondDelete(caller(req));
  res.status(out.httpStatus).json(out.body);
});

// ─── POST /:id/events/:eventId/transmit ── send a recorded event (WP) ──
router.post('/:id/events/:eventId/transmit', requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const out = await transmitInbondEvent({ ...caller(req), eventId: String(req.params.eventId) });
  res.status(out.httpStatus).json(out.body);
});

// ─── POST /:id/reopen ── cancelled or rejected back to draft ──
// CBP has no amend: a correction is cancel, reopen, fix and resend under
// the same in-bond number (In-Bond Process Document v2.1, p.11).
router.post('/:id/reopen', async (req: AuthRequest, res: Response): Promise<void> => {
  const existing = await prisma.inbondFiling.findFirst({
    where: { id: String(req.params.id), orgId: req.user!.orgId },
  });
  if (!existing) {
    res.status(404).json({ error: 'In-bond filing not found' });
    return;
  }
  const allowed = canReopenInbond(existing);
  if (!allowed.ok) {
    res.status(409).json({ error: allowed.reason, code: 'INBOND_ACTION_NOT_ALLOWED' });
    return;
  }
  const reopened = await prisma.$transaction(async (tx) => {
    const { count } = await tx.inbondFiling.updateMany({
      where: { id: existing.id, status: existing.status, pendingAction: null },
      data: { status: 'DRAFT', wireText: null },
    });
    if (count === 0) return false;
    await tx.inbondStatusHistory.create({
      data: { filingId: existing.id, status: 'DRAFT', message: `Reopened from ${existing.status.toLowerCase()} for correction`, changedById: req.user!.id },
    });
    await record(tx, actorOf(req), { action: 'inbond.reopened', entityType: 'inbond_filing', entityId: existing.id, details: { was: existing.status } });
    return true;
  });
  if (!reopened) {
    res.status(409).json({ error: 'This in-bond changed while you were reopening it; reload and try again.' });
    return;
  }
  const filing = await prisma.inbondFiling.findUnique({ where: { id: existing.id } });
  res.json({ filing });
});

export default router;
