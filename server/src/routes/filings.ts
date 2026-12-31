import { acknowledged } from '../services/clients/readiness.js';
import { notOurs, sameImporter } from '../services/clients/clients.js';
import { answered, certain, claimIsf, leftUnknown, onItsWay, releaseIsf, UNKNOWN_RESULT } from '../services/customsCityClaim.js';
import { isfBills, newBills } from '../services/cbp/sameBill.js';
import { Router, Response } from 'express';
import { withGuidance } from '../services/cbp/conditions.js';
import { answeredAfterAll, isOverdue } from '../services/cbp/unanswered.js';
import { loadOrgCbpConfig } from '../services/cbp/filerIdentity.js';
import { transmitIsfNative } from '../services/cbp/nativeIsf.js';
import { canStartIsfAction, invalidIsfDates, isfEditsToRow } from '../services/cbp/isfLifecycle.js';
import { isfFilingDeadline } from '../services/isfDeadline.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { mapFilingToCC, mapFilingToISF5CC, mapFilingToCCPayload } from '../services/customscity.js';
import { abiGateway } from '../services/abi/gateway.js';
import { validateFiling, isValidTransition, getAllowedTransitions, ValidationResult } from '../services/validation.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { notifyFilingSubmitted, notifyFilingRejected, notifyFilingAmended, notifyFilingCancelled, notifyApiError } from '../services/notifications.js';
import { recordScoreSnapshot, triggerForStatus } from '../services/compliance/scoreSnapshot.js';
import { filingMutationLimiter, ccApiLimiter } from '../middleware/rateLimiter.js';
import { translateValidationErrors, translateCBPRejection, sanitizeErrorMessage } from '../services/errorTranslator.js';
import { getOrgEntitlements } from '../services/entitlements.js';
import { billShipmentForFiling } from '../services/shipmentBilling.js';
import { CAPABILITIES } from '../config/plans.js';
import { addressSchema, commoditySchema, containerSchema, createFilingInAppSchema, createFilingSchema, manufacturerSchema, updateFilingSchema } from '../schemas/filing.js';
import { createFilingForOrg, submitFilingToCBP } from '../services/filingWrite.js';
import { deleteDraft, ENTRY_WAS_SENT, WAS_SENT, type Deleted } from '../services/deleteDraft.js';
import { editRecord, isStale, STALE, STALE_SEND } from '../services/editRecord.js';
import logger from '../config/logger.js';
import { cutoffOf, listQuerySchema, listWhere, withListFacts } from '../services/filings/listQuery.js';
import { NOTHING_TO_ASK } from '../services/approvals/gate.js';
import { sendAsOf } from './sendAs.js';

const router = Router();

// All routes require auth
router.use(authMiddleware);

// Helper to safely extract a single param string (Express v5 types `string | string[]`)
const paramId = (req: AuthRequest): string => {
  const id = req.params.id;
  return Array.isArray(id) ? id[0] : id;
};

// ─── Zod Schemas ──────────────────────────────────────────
// The ISF schemas (addressSchema, commoditySchema, containerSchema,
// createFilingSchema) now live in ../schemas/filing.ts so the write services
// and the public API can validate against the same contract. The
// consolidation-only schemas that EXTEND them stay here.

// One Master BOL + N House BOLs → N draft filings sharing a generated
// consolidationId. Shared fields (vessel, voyage, port, bond...) come from
// the parent payload; per-HBL overrides ride alongside in `perHbl`.
//
// CONSOLIDATION MODES — mirrors how operators actually file:
//   • `buyer`  — same importer/consignee/buyer/ship-to across all HBLs,
//                vendors (seller, manufacturer) differ per HBL. The common
//                retail-import scenario.
//   • `lcl`    — Less-than-Container-Load. Multiple independent shipments
//                share one container. Importer/consignee/buyer/ship-to all
//                differ per HBL alongside the vendors. Consolidator + CSL
//                stay shared (one forwarder did the consolidation).
//
// The mode is recorded for audit + future analytics, and it drives which
// fields the frontend renders as per-HBL tab strips. The backend itself is
// mode-agnostic: it just applies each `perHbl[i]` field-by-field on top of
// the shared payload, and silently ignores fields that weren't overridden.
const perHblOverrideSchema = z
  .object({
    // Importer / consignee — LCL mode only.
    importerName: z.string().max(35).optional(),
    importerNumber: z.string().max(50).optional(),
    consigneeName: z.string().max(35).optional(),
    consigneeNumber: z.string().max(50).optional(),
    consigneeAddress: addressSchema.optional(),
    // Trade parties.
    buyer: addressSchema.optional(),
    seller: addressSchema.optional(),
    shipToParty: addressSchema.optional(),
    // Manufacturer — wizard sends a single address; mirror standard create.
    manufacturer: manufacturerSchema.or(z.array(manufacturerSchema)).optional(),
    // Cargo — already supported in PR 2.
    commodities: z.array(commoditySchema).optional(),
    containers: z.array(containerSchema).optional(),
  })
  .strict();

const createConsolidationSchema = createFilingInAppSchema.extend({
  // Suppress the single houseBol in favour of an explicit list. We don't
  // strip it from the parent schema because the standard create route
  // still accepts it.
  houseBol: z.never().optional(),
  houseBills: z
    .array(z.string().trim().min(1, 'House BOL cannot be empty').max(100))
    .min(2, 'A consolidation needs at least 2 house bills — use the standard create for a single HBL')
    .max(50, 'Consolidations are capped at 50 house bills per shipment'),
  /**
   * Consolidation type. Carried for audit (audit log + future filtering) —
   * the backend's actual merge logic is mode-agnostic.
   */
  consolidationMode: z.enum(['buyer', 'lcl']).default('buyer'),
  /**
   * Per-HBL overrides — index-aligned to `houseBills`. Optional; omitted
   * entries inherit every shared field from the parent payload.
   */
  perHbl: z.array(perHblOverrideSchema).optional(),
});

// ─── POST /api/v1/filings — Create new filing ─────────────
router.post('/', filingMutationLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = createFilingInAppSchema.parse(req.body);
    const wrong = await notOurs(prisma, req.user!.orgId, data.clientId);
    if (wrong) {
      res.status(wrong.status).json(wrong.body);
      return;
    }
    const filing = await createFilingForOrg({
      data,
      orgId: req.user!.orgId,
      userId: req.user!.id,
      meta: getRequestMeta(req),
    });
    res.status(201).json(filing);
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.flatten() });
      return;
    }
    throw err;
  }
});

// ─── POST /api/v1/filings/consolidation ───────────────────
// Create a multi-HBL consolidation: one Master BOL, N House BOLs → N draft
// filings that share a generated consolidationId. Each filing reaches CBP as
// its own ISF document at the house-bill level (CBP requirement), and each
// will consume its own plan slot at /submit time — there is intentionally no
// "consolidation discount" in billing.
router.post('/consolidation', filingMutationLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = createConsolidationSchema.parse(req.body);
    // Strip the never-typed houseBol stub so it doesn't leak through.
    const { houseBol: _unused, houseBills, perHbl, consolidationMode, ...shared } = data;

    // perHbl must align 1:1 with houseBills when provided. We accept a
    // shorter array (trailing inherits) but reject longer than houseBills.
    if (perHbl && perHbl.length > houseBills.length) {
      res.status(400).json({
        error: 'per_hbl_misaligned',
        message: `perHbl has ${perHbl.length} entries but only ${houseBills.length} house bills`,
      });
      return;
    }

    // Reject duplicate house bills within the same consolidation — these
    // would create CBP-rejectable siblings (same BOLNumber twice).
    const normalised = houseBills.map((h) => h.trim());
    const dupes = normalised.filter((h, i) => normalised.indexOf(h) !== i);
    if (dupes.length > 0) {
      res.status(400).json({
        error: 'duplicate_house_bills',
        message: 'House bills must be unique within a consolidation',
        duplicates: Array.from(new Set(dupes)),
      });
      return;
    }

    const wrong = await notOurs(prisma, req.user!.orgId, shared.clientId);
    if (wrong) {
      res.status(wrong.status).json(wrong.body);
      return;
    }

    const filingDeadline = isfFilingDeadline(shared.estimatedDeparture, shared.estimatedLading);

    const consolidationId = randomUUID();

    // Create all N drafts in a single transaction so partial failure leaves
    // no orphaned siblings. statusHistory is created in the same tx.
    const created = await prisma.$transaction(async (tx) => {
      const rows = await Promise.all(
        normalised.map((hbl, idx) => {
          // Per-HBL override: apply field-by-field on top of the shared
          // baseline. A field present and non-empty on the override wins;
          // anything else inherits the shared value. Arrays use length>0
          // as the "is set" check so empty payloads from the client don't
          // accidentally blank out the shared list.
          const o = perHbl?.[idx];
          const filingCommodities =
            o?.commodities && o.commodities.length > 0 ? o.commodities : shared.commodities;
          const filingContainers =
            o?.containers && o.containers.length > 0 ? o.containers : shared.containers;

          return tx.filing.create({
            data: {
              orgId: req.user!.orgId,
              createdById: req.user!.id,
              filingType: shared.filingType,
              status: 'draft',
              consolidationId,
              // The chosen client is the shared importer: another one is found by its number.
              clientId: o?.importerNumber && !sameImporter(o.importerNumber, shared.importerNumber) ? null : shared.clientId,
              // ── LCL-mode overrides (per-HBL importer/consignee) ──
              importerName:    o?.importerName    ?? shared.importerName,
              importerNumber:  o?.importerNumber  ?? shared.importerNumber,
              consigneeName:   o?.consigneeName   ?? shared.consigneeName,
              consigneeNumber: o?.consigneeNumber ?? shared.consigneeNumber,
              consigneeAddress: (o?.consigneeAddress ?? shared.consigneeAddress) ?? undefined,
              // ── Trade parties (vendors always per-HBL; buyer/ship-to LCL only) ──
              manufacturer:  (o?.manufacturer  ?? shared.manufacturer) ?? undefined,
              seller:        (o?.seller        ?? shared.seller)       ?? undefined,
              buyer:         (o?.buyer         ?? shared.buyer)        ?? undefined,
              shipToParty:   (o?.shipToParty   ?? shared.shipToParty)  ?? undefined,
              // Consolidator + container stuffing are always shared.
              containerStuffingLocation: shared.containerStuffingLocation ?? undefined,
              consolidator: shared.consolidator ?? undefined,
              // ── Shipping logistics (always shared) ──
              masterBol: shared.masterBol,
              houseBol: hbl,
              scacCode: shared.scacCode,
              vesselName: shared.vesselName,
              voyageNumber: shared.voyageNumber,
              foreignPortOfUnlading: shared.foreignPortOfUnlading,
              placeOfDelivery: shared.placeOfDelivery,
              estimatedDeparture: shared.estimatedDeparture ? new Date(shared.estimatedDeparture) : undefined,
              estimatedArrival: shared.estimatedArrival ? new Date(shared.estimatedArrival) : undefined,
              estimatedLading: shared.estimatedLading ? new Date(shared.estimatedLading) : undefined,
              filingDeadline: filingDeadline ?? undefined,
              bondType: shared.bondType,
              bondSuretyCode: shared.bondSuretyCode,
              bondReferenceNumber: shared.bondReferenceNumber,
              houseBillScac: shared.houseBillScac || undefined,
              isfFilerMode: shared.isfFilerMode ?? undefined,
              isf5Data: shared.isf5Data ?? undefined,
              // ── Cargo (commodities per-HBL via PR 2 + containers optional) ──
              commodities: filingCommodities,
              containers: filingContainers,
              statusHistory: {
                create: {
                  status: 'draft',
                  message: `Filing created (consolidation ${consolidationId.slice(0, 8)}, ${consolidationMode} mode, HBL ${hbl})`,
                  changedById: req.user!.id,
                },
              },
            },
          });
        }),
      );
      return rows;
    });

    const meta = getRequestMeta(req);
    writeAuditLog({
      orgId: req.user!.orgId,
      userId: req.user!.id,
      action: 'filing.consolidation_created',
      entityType: 'filing',
      entityId: consolidationId,
      newValue: {
        consolidationId,
        consolidationMode,
        masterBol: shared.masterBol,
        houseBolCount: normalised.length,
        perHblOverrideCount: (perHbl ?? []).filter((o) => Object.keys(o).length > 0).length,
        filingIds: created.map((f) => f.id),
      },
      ...meta,
    });

    res.status(201).json({
      consolidationId,
      consolidationMode,
      count: created.length,
      filings: created,
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.flatten() });
      return;
    }
    throw err;
  }
});

// ─── GET /api/v1/filings — List filings ───────────────────
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query', details: parsed.error.flatten() });
    return;
  }
  const q = parsed.data;
  const orgId = req.user!.orgId;
  const where = listWhere(orgId, q);

  const [filings, total] = await Promise.all([
    prisma.filing.findMany({
      where,
      // Ties (same status, same importer) need a fixed order, or rows repeat or vanish between pages.
      orderBy: [{ [q.sortBy]: q.sortOrder }, { id: 'asc' }],
      skip: (q.page - 1) * q.limit,
      take: q.limit,
      include: {
        createdBy: {
          select: { firstName: true, lastName: true, email: true },
        },
      },
    }),
    prisma.filing.count({ where }),
  ]);

  // House bills of one master can land on different pages, so count them here.
  const groupIds = [...new Set(filings.map((f) => f.consolidationId).filter((id): id is string => !!id))];
  const groups = groupIds.length
    ? await prisma.filing.groupBy({ by: ['consolidationId'], where: { orgId, consolidationId: { in: groupIds } }, _count: { _all: true } })
    : [];
  const groupSizes = new Map(groups.map((g) => [g.consolidationId as string, g._count._all]));

  res.json({
    data: withListFacts(filings, groupSizes),
    pagination: {
      total,
      page: q.page,
      limit: q.limit,
      totalPages: Math.ceil(total / q.limit),
    },
  });
});

// ─── GET /api/v1/filings/facets — Counts for the list's filters ──
// Status counts follow every other filter, so a tab's number matches what it opens.
router.get('/facets', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query', details: parsed.error.flatten() });
    return;
  }
  const orgId = req.user!.orgId;
  const [byStatus, origins] = await Promise.all([
    prisma.filing.groupBy({ by: ['status'], where: listWhere(orgId, parsed.data, { skipStatus: true }), _count: { _all: true } }),
    prisma.$queryRaw<{ code: string; count: number }[]>`
      SELECT commodities->0->>'countryOfOrigin' AS code, COUNT(*)::int AS count
      FROM filings
      WHERE org_id = ${orgId}::uuid AND commodities->0->>'countryOfOrigin' IS NOT NULL
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 60`,
  ]);
  res.set('Cache-Control', 'private, no-store').json({
    status: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
    origins,
  });
});

// ─── GET /api/v1/filings/same-bill — Other live ISFs on this bill ──
// The wizard warns (does not block) when the bill is already on another ISF.
// A house bill is matched on its house number; a regular bill on its master.
const sameBillQuery = z.object({
  masterBol: z.string().trim().max(50).optional(),
  houseBol: z.string().trim().max(50).optional(),
  excludeId: z.string().uuid().optional(),
});

router.get('/same-bill', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = sameBillQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query', details: parsed.error.flatten() });
    return;
  }
  const { masterBol, houseBol, excludeId } = parsed.data;
  if (!houseBol && !masterBol) {
    res.json({ data: [], total: 0 });
    return;
  }
  const bill: Prisma.FilingWhereInput = houseBol
    ? { houseBol: { equals: houseBol, mode: 'insensitive' } }
    : { masterBol: { equals: masterBol, mode: 'insensitive' }, OR: [{ houseBol: null }, { houseBol: '' }] };
  const where: Prisma.FilingWhereInput = {
    orgId: req.user!.orgId,
    ...(excludeId && { id: { not: excludeId } }),
    status: { not: 'cancelled' },
    cbpState: { not: 'DELETED' },
    ...bill,
  };
  // The wizard links the newest few but states the full count.
  const [data, total] = await Promise.all([
    prisma.filing.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, status: true, masterBol: true, houseBol: true, createdAt: true },
    }),
    prisma.filing.count({ where }),
  ]);
  res.set('Cache-Control', 'private, no-store').json({ data, total });
});

// ─── GET /api/v1/filings/:id — Get single filing ──────────
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
    include: {
      createdBy: {
        select: { firstName: true, lastName: true, email: true },
      },
      statusHistory: {
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  res.json({ ...filing, cutoff: cutoffOf(filing) });
});

// ─── PATCH /api/v1/filings/:id — Update draft filing ──────
router.patch('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = updateFilingSchema.safeParse(req.body);
  const where = { id: paramId(req), orgId: req.user!.orgId };
  const saved = await editRecord('filings', where.id, where.orgId, req.body, async (db) => {
    const existing = await db.filing.findFirst({ where });
    if (!existing) {
      return { status: 404, body: { error: 'Filing not found' } };
    }
    if (existing.status !== 'draft' && existing.status !== 'rejected') {
      return { status: 400, body: { error: 'Only draft or rejected filings can be edited' } };
    }
    if (existing.pendingAction) { // a draft on its way through CustomsCity
      return { status: 409, body: { error: 'Not saved. This ISF is being sent.', code: 'ISF_ALREADY_PENDING' } };
    }
    if (!parsed.success) {
      return { status: 400, body: { error: 'Validation failed', details: parsed.error.flatten() } };
    }
    if (isStale(req.body, existing)) {
      return { status: 409, body: STALE };
    }

    // undefined = not sent, keep it; null = cleared.
    const data = parsed.data;
    const wrong = await notOurs(db, where.orgId, data.clientId);
    if (wrong) return wrong;
    const json = <T,>(v: T | null | undefined) => (v === null ? Prisma.DbNull : v);
    const date = (v: string | null | undefined) => (v ? new Date(v) : v === null ? null : undefined);

    // Recalculate deadline if departure or lading changed
    let filingDeadline: Date | null | undefined;
    if (data.estimatedDeparture !== undefined || data.estimatedLading !== undefined) {
      filingDeadline = isfFilingDeadline(
        data.estimatedDeparture === undefined ? existing.estimatedDeparture : data.estimatedDeparture,
        data.estimatedLading === undefined ? existing.estimatedLading : data.estimatedLading,
      );
    }

    await db.filing.updateMany({
      where,
      data: {
        ...data,
        consigneeAddress: json(data.consigneeAddress),
        manufacturer: json(data.manufacturer),
        seller: json(data.seller),
        buyer: json(data.buyer),
        shipToParty: json(data.shipToParty),
        containerStuffingLocation: json(data.containerStuffingLocation),
        consolidator: json(data.consolidator),
        isf5Data: json(data.isf5Data),
        estimatedDeparture: date(data.estimatedDeparture),
        estimatedArrival: date(data.estimatedArrival),
        estimatedLading: date(data.estimatedLading),
        filingDeadline,
      },
    });
    return { status: 200, body: await db.filing.findFirst({ where }) };
  });
  res.status(saved.status).json(saved.body);
});

// ─── DELETE /api/v1/filings/:id — Delete draft filing ─────
router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await deleteDraft('filing', paramId(req), { orgId: req.user!.orgId, userId: req.user!.id, ...getRequestMeta(req) });
  if (outcome === 'not_found') res.status(404).json({ error: 'Filing not found' });
  else if (outcome === 'not_a_draft') res.status(400).json({ error: 'Only draft filings can be deleted' });
  else if (outcome === 'was_sent') res.status(409).json(WAS_SENT);
  else if (outcome === 'entry_was_sent') res.status(409).json(ENTRY_WAS_SENT);
  else res.json({ message: 'Filing deleted' });
});

// ─── POST /api/v1/filings/:id/submit — Submit to CBP ──────
router.post('/:id/submit', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await submitFilingToCBP({
    filingId: paramId(req),
    orgId: req.user!.orgId,
    userId: req.user!.id,
    requestMeta: getRequestMeta(req),
    duplicateReason: req.body?.duplicateReason,
    acknowledgeWarnings: acknowledged(req.body?.acknowledgeWarnings),
    opened: req.body,
    sendAs: sendAsOf(req),
  });
  res.status(outcome.httpStatus).json(outcome.body);
});

// ─── GET /api/v1/filings/:id/cbp — native CBP activity for this filing ──
// Every transmission (what was sent, when, its outcome) with CBP's decoded
// responses (verdict, conditions in CBP's words). Drives the live timeline.
router.get('/:id/cbp', async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
    select: { id: true, status: true, cbpState: true, pendingAction: true, isfFilerCode: true, cbpTransactionId: true, rejectedChanges: true },
  });
  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }
  const transmissions = await prisma.cbpTransmission.findMany({
    where: { entityType: 'filing', entityId: filing.id, orgId: req.user!.orgId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, environment: true, action: true, filerCode: true, status: true,
      sentAt: true, respondedAt: true, createdAt: true, lastError: true, isfTransactionNumber: true,
      inbound: { orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }], select: { id: true, application: true, receivedAt: true, parsed: true, matchedEntityType: true } },
    },
  });
  res.json({
    filing,
    transmissions: transmissions.map((t) => ({
      ...t,
      overdue: isOverdue(t),
      answeredAfterAll: answeredAfterAll(t),
      inbound: t.inbound.map((m) => ({ ...m, parsed: m.parsed && withGuidance(m.parsed as any) })),
    })),
  });
});

// ─── POST /api/v1/filings/:id/amend — Submit amendment ─────
router.post('/:id/amend', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  if (isStale(req.body, filing)) {
    res.status(409).json(STALE_SEND);
    return;
  }

  // Native gateway: an amendment is a CBP REPLACE of the ISF on file. The
  // edits are sent but held off the filing; CBP's verdict settles it (a
  // rejected replace leaves the filing as the version CBP still holds).
  if (((await loadOrgCbpConfig(req.user!.orgId))?.gateway ?? 'NATIVE') === 'NATIVE') {
    const parsedUpdates = createFilingSchema.partial().safeParse(req.body);
    if (!parsedUpdates.success) {
      res.status(400).json({ error: 'Validation failed', details: parsedUpdates.error.flatten() });
      return;
    }
    const allowed = canStartIsfAction(filing, 'REPLACE');
    if (!allowed.ok) {
      res.status(409).json({ error: allowed.reason, code: 'ISF_ACTION_NOT_ALLOWED' });
      return;
    }
    const badDates = invalidIsfDates(parsedUpdates.data);
    if (badDates.length > 0) {
      res.status(400).json({ error: 'Validation failed', details: { fieldErrors: Object.fromEntries(badDates.map((f) => [f, ['Invalid date']])) } });
      return;
    }
    const edits = Object.keys(parsedUpdates.data).length > 0 ? parsedUpdates.data : undefined;
    const out = await transmitIsfNative({ filingId: filing.id, orgId: req.user!.orgId, userId: req.user!.id, action: 'REPLACE', edits, duplicateReason: req.body?.duplicateReason, acknowledgeWarnings: acknowledged(req.body?.acknowledgeWarnings), checkedVersion: filing.version, sendAs: sendAsOf(req) });
    res.status(out.httpStatus).json(out.body);
    return;
  }

  if (sendAsOf(req).ask) {
    res.status(NOTHING_TO_ASK.httpStatus).json(NOTHING_TO_ASK.body);
    return;
  }

  // Only what CBP holds can be amended. CustomsCity does not tell us CBP's answer to an amendment, so waiting for it would be forever.
  if (filing.status !== 'accepted' && filing.status !== 'amended') {
    res.status(400).json({
      error: `Filing cannot be amended from "${filing.status}" status. Only accepted filings can be amended.`,
      allowedTransitions: getAllowedTransitions(filing.status),
    });
    return;
  }

  if (!filing.ccFilingId) {
    res.status(400).json({ error: 'Filing has no CBP reference ID — cannot amend. The filing must be submitted first.' });
    return;
  }

  let updates: Partial<z.infer<typeof createFilingSchema>>;
  try {
    updates = createFilingSchema.partial().parse(req.body);
  } catch (err) {
    if (!(err instanceof z.ZodError)) throw err;
    res.status(400).json({ error: 'Validation failed', details: err.flatten() });
    return;
  }

  // Nothing says which manufacturer made a line: refuse before anything is sent.
  const unassigned = validateFiling({ ...filing, ...updates }).errors.filter((e) => e.code === 'MANUFACTURER_LINES');
  if (unassigned.length > 0) {
    res.status(400).json({ error: 'Filing has validation errors', validationErrors: unassigned });
    return;
  }

  const badDates = invalidIsfDates(updates);
  if (badDates.length > 0) {
    res.status(400).json({ error: 'Validation failed', details: { fieldErrors: Object.fromEntries(badDates.map((f) => [f, ['Invalid date']])) } });
    return;
  }
  const data = isfEditsToRow(updates, filing);
  // Saved only once CustomsCity took it: until then the ISF says what CBP holds.
  const amended = { ...filing, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) } as typeof filing;
  const ccPayload = mapFilingToCCPayload(amended);
  ccPayload.sendAs = 'change'; // Amendment
  if (ccPayload.body[0]) {
    ccPayload.body[0].amendmentCode = 'FR'; // Full Replace for amendments
  }

  const bills = isfBills(amended);
  const who = { orgId: req.user!.orgId, filingId: filing.id, userId: req.user!.id };
  let log = { id: '' };
  const refused = await claimIsf(filing, { userId: req.user!.id, duplicateReason: req.body?.duplicateReason, bills: newBills(bills, isfBills(filing)) }, async (tx) => {
    log = await tx.submissionLog.create({ data: { ...who, method: 'POST', url: '/api/documents (amendment)', ...onItsWay(bills, ccPayload) } });
  });
  if (refused) {
    res.status(refused.httpStatus).json(refused.body);
    return;
  }
  // Released before the answer, so that whoever gets it can go on at once.
  const release = () => releaseIsf(filing.id).catch(() => undefined); // the reaper does it later
  try {
    const ccResult = certain(await abiGateway.createDocument(ccPayload));
    if (!ccResult.persisted || ccResult.status >= 400) {
      await answered(prisma, log.id, ccPayload, ccResult);
      await release();
      res.status(422).json({
        error: 'Amendment was rejected due to validation errors. Please review and correct the issues.',
        validationErrors: translateValidationErrors(
          ccResult.validationErrors?.filter((e: any) => e.field).map((e: any) => `${e.field}: ${e.message}`) || []
        ),
        rawErrors: ccResult.validationErrors,
      });
      return;
    }

    const amendSendPayload = { type: filing.filingType === 'ISF-5' ? 'isf-5' : 'isf', sendAs: 'change', BOLNumber: [amended.houseBol ?? amended.masterBol] };
    log = await prisma.$transaction(async (tx) => {
      await answered(tx, log.id, ccPayload, ccResult);
      return tx.submissionLog.create({ data: { ...who, method: 'POST', url: '/api/send (amendment)', ...onItsWay(bills, amendSendPayload) } });
    });
    const sendResult = certain(await abiGateway.sendDocument(amendSendPayload));
    if (sendResult.status >= 400) {
      await answered(prisma, log.id, amendSendPayload, sendResult);
      await release();
      res.status(422).json({ error: 'The filing system refused this amendment, so CBP still has the earlier version. Nothing was changed.', apiResponse: sendResult.data });
      return;
    }

    const updatedFiling = await prisma.$transaction(async (tx) => {
      await answered(tx, log.id, amendSendPayload, sendResult);
      return tx.filing.update({ where: { id: filing.id }, data: { ...data, status: 'amended', amendedAt: new Date() } });
    });
    await prisma.filingStatusHistory.create({
      data: {
        filingId: filing.id,
        status: 'amended',
        message: 'Filing amendment submitted',
        ccResponse: ccResult.data as any,
        changedById: req.user!.id,
      },
    });
    await recordScoreSnapshot(filing.id, 'amended');

    const meta = getRequestMeta(req);
    writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id,
      action: 'filing.amended', entityType: 'filing', entityId: filing.id,
      oldValue: { status: filing.status },
      newValue: { status: 'amended', amendments: updates },
      ...meta,
    });
    notifyFilingAmended(req.user!.orgId, req.user!.id, filing.id, updatedFiling);

    await release();
    res.json({ filing: updatedFiling, ccResponse: ccResult.data });
  } catch (err: any) {
    await leftUnknown(log.id, err.message);
    await release();
    res.status(502).json({ error: UNKNOWN_RESULT, message: err.message });
    notifyApiError(req.user!.orgId, req.user!.id, `Failed to amend filing: ${err.message}`);
  }
});

// ─── POST /api/v1/filings/:id/cancel — Cancel a filing ────
router.post('/:id/cancel', filingMutationLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  // Native gateway: an ISF that CBP holds is removed with a CBP DELETE; it
  // only becomes 'cancelled' once CBP accepts the delete. A draft that never
  // reached CBP is simply discarded below.
  if (filing.cbpState === 'ON_FILE' && ((await loadOrgCbpConfig(req.user!.orgId))?.gateway ?? 'NATIVE') === 'NATIVE') {
    const out = await transmitIsfNative({ filingId: filing.id, orgId: req.user!.orgId, userId: req.user!.id, action: 'DELETE', sendAs: sendAsOf(req) });
    res.status(out.httpStatus).json(out.body);
    return;
  }

  if (sendAsOf(req).ask) {
    res.status(NOTHING_TO_ASK.httpStatus).json(NOTHING_TO_ASK.body);
    return;
  }

  if (!isValidTransition(filing.status, 'cancelled')) {
    res.status(400).json({
      error: `Filing cannot be cancelled from "${filing.status}" status`,
      allowedTransitions: getAllowedTransitions(filing.status),
    });
    return;
  }

  // Taken first, so it cannot be cancelled here while it is being sent.
  const refused = await claimIsf(filing, { userId: req.user!.id, nothingSent: !filing.ccFilingId });
  if (refused) {
    res.status(refused.httpStatus).json(refused.body);
    return;
  }

  // If filing was submitted to CC, send delete/cancel
  if (filing.ccFilingId) {
    try {
      const ccPayload = mapFilingToCCPayload(filing);
      ccPayload.sendAs = 'cancel'; // Cancel/Delete per official docs

      const ccResult = await abiGateway.createDocument(ccPayload);

      await prisma.submissionLog.create({
        data: {
          orgId: req.user!.orgId,
          filingId: filing.id,
          userId: req.user!.id,
          method: 'POST',
          url: '/api/documents (cancellation)',
          requestPayload: ccPayload as any,
          responseStatus: ccResult.status,
          responseBody: ccResult.data as any,
          latencyMs: ccResult.latencyMs,
        },
      });

      if (!ccResult.persisted) {
        console.warn('[Cancel] CC API rejected cancellation payload — proceeding with local cancel');
      } else {
        // Send the cancel to CBP
        const cancelDocType = filing.filingType === 'ISF-5' ? 'isf-5' : 'isf';
        const cancelSendPayload = { type: cancelDocType, sendAs: 'cancel', BOLNumber: [filing.houseBol ?? filing.masterBol] };
        const sendResult = await abiGateway.sendDocument(cancelSendPayload);
        await prisma.submissionLog.create({
          data: {
            orgId: req.user!.orgId,
            filingId: filing.id,
            userId: req.user!.id,
            method: 'POST',
            url: '/api/send (cancellation)',
            requestPayload: cancelSendPayload as any,
            responseStatus: sendResult.status,
            responseBody: sendResult.data as any,
            latencyMs: sendResult.latencyMs,
          },
        });
      }
    } catch (err: any) {
      // Log but don't block cancellation if CC API fails
      console.error('[Cancel] CC API call failed:', err.message);
    }
  }

  const updatedFiling = await prisma.filing.update({
    where: { id: filing.id },
    data: {
      status: 'cancelled',
      cancelledAt: new Date(),
      pendingAction: null,
    },
  });

  await prisma.filingStatusHistory.create({
    data: {
      filingId: filing.id,
      status: 'cancelled',
      message: req.body?.reason || 'Filing cancelled by user',
      changedById: req.user!.id,
    },
  });
  await recordScoreSnapshot(filing.id, 'cancelled');

  const meta = getRequestMeta(req);
  writeAuditLog({
    orgId: req.user!.orgId, userId: req.user!.id,
    action: 'filing.cancelled', entityType: 'filing', entityId: filing.id,
    oldValue: { status: filing.status },
    newValue: { status: 'cancelled', reason: req.body?.reason },
    ...meta,
  });
  notifyFilingCancelled(req.user!.orgId, req.user!.id, filing.id, filing);

  res.json({ filing: updatedFiling });
});

// ─── POST /api/v1/filings/:id/validate — Validate filing ──
router.post('/:id/validate', async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  const validation = validateFiling(filing);
  res.json(validation);
});

// ─── GET /api/v1/filings/consolidations/:id — sibling filings ──
// Lightweight: returns just enough for the consolidation strip and the
// list-page popover (id, houseBol, status, masterBol, createdAt). Ordered
// by createdAt so the "primary" filing — the one created first — comes
// first, matching the wizard's primary/additional distinction.
router.get('/consolidations/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const consolidationId = paramId(req);
  if (!consolidationId) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  const filings = await prisma.filing.findMany({
    where: { consolidationId, orgId: req.user!.orgId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      houseBol: true,
      masterBol: true,
      status: true,
      createdAt: true,
      filingDeadline: true,
    },
  });
  res.json({ consolidationId, count: filings.length, filings });
});

// ─── GET /api/v1/filings/stats — Dashboard stats ──────────
router.get('/stats/overview', async (req: AuthRequest, res: Response): Promise<void> => {
  const orgId = req.user!.orgId;

  const [total, byStatus, recentFilings] = await Promise.all([
    prisma.filing.count({ where: { orgId } }),
    prisma.filing.groupBy({
      by: ['status'],
      where: { orgId },
      _count: { id: true },
    }),
    prisma.filing.findMany({
      where: { orgId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        filingType: true,
        status: true,
        importerName: true,
        masterBol: true,
        vesselName: true,
        filingDeadline: true,
        createdAt: true,
        submittedAt: true,
      },
    }),
  ]);

  const statusCounts: Record<string, number> = {};
  byStatus.forEach((s) => {
    statusCounts[s.status] = s._count.id;
  });

  res.json({
    total,
    statusCounts,
    recentFilings,
  });
});

// ─── POST /api/v1/filings/:id/check-status — Poll CC for CBP response ──
router.post('/:id/check-status', ccApiLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  // Native filings are settled by CBP's own responses (inbound dispatcher).
  if (filing.lastTransmissionId) {
    res.json({
      statusChanged: false,
      status: filing.status,
      message: 'CBP responses for this filing arrive automatically; no manual check is needed.',
    });
    return;
  }

  // Only check status for submitted filings (waiting for CBP response)
  if (filing.status !== 'submitted') {
    res.json({
      filing,
      ccStatus: null,
      messages: [],
      statusChanged: false,
      message: `Filing is "${filing.status}" — no status check needed`,
    });
    return;
  }

  const masterBol = filing.masterBol;
  const houseBol = filing.houseBol;

  if (!masterBol && !houseBol) {
    res.status(400).json({ error: 'Filing has no BOL numbers — cannot check status' });
    return;
  }

  try {
    // ── 1. Query CC /api/document-status ──
    const statusParams: Record<string, string> = {
      manifestType: 'ISF',
      skip: '0',
    };
    if (masterBol) statusParams.masterBOLNumber = masterBol;
    else if (houseBol) statusParams.houseBOLNumber = houseBol;

    const statusResult = await abiGateway.getDocumentStatus(statusParams);

    // Log the API call
    await prisma.submissionLog.create({
      data: {
        orgId: req.user!.orgId,
        filingId: filing.id,
        userId: req.user!.id,
        method: 'GET',
        url: '/api/document-status',
        requestPayload: statusParams as any,
        responseStatus: statusResult.status,
        responseBody: statusResult.data as any,
        latencyMs: statusResult.latencyMs,
      },
    });

    const statusData = statusResult.data;
    const documents = statusData?.data ?? [];

    // Find the matching document status
    const matchingDoc = documents.find((d: any) =>
      (houseBol && d.bol === houseBol) ||
      (masterBol && d.masterBOL === masterBol)
    ) || documents[0];

    // ── 2. Query CC /api/messages for the full CBP message timeline ──
    let messages: any[] = [];
    if (houseBol) {
      try {
        // Build date range: from filing submission to now
        const dateFrom = filing.submittedAt
          ? new Date(new Date(filing.submittedAt).getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
          : '2025-01-01';
        const dateTo = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

        const msgParams: Record<string, string> = {
          type: 'ISF',
          houseBOLNumber: houseBol,
          skip: '0',
          dateFrom,
          dateTo,
          typeDate: 'createdDate',
        };
        if (masterBol) msgParams.masterBOLNumber = masterBol;

        const msgResult = await abiGateway.getMessages(msgParams);
        messages = msgResult.data?.data ?? [];

        // Log
        await prisma.submissionLog.create({
          data: {
            orgId: req.user!.orgId,
            filingId: filing.id,
            userId: req.user!.id,
            method: 'GET',
            url: '/api/messages',
            requestPayload: msgParams as any,
            responseStatus: msgResult.status,
            responseBody: msgResult.data as any,
            latencyMs: msgResult.latencyMs,
          },
        });
      } catch (msgErr: any) {
        console.warn(`[Status Check] Messages fetch failed for filing ${filing.id}:`, msgErr.message);
        // Non-fatal — we can still use document-status
      }
    }

    // ── 3. Determine if status changed ──
    const ccStatus = matchingDoc?.status?.toUpperCase(); // "ACCEPTED", "REJECTED", "ON HOLD", etc.
    let newStatus: string | null = null;

    if (ccStatus === 'ACCEPTED' || ccStatus === 'BILL ACCEPTED') {
      newStatus = 'accepted';
    } else if (ccStatus === 'REJECTED' || ccStatus === 'BILL REJECTED') {
      newStatus = 'rejected';
    } else if (ccStatus === 'ON HOLD' || ccStatus === 'HELD') {
      newStatus = 'on_hold';
    }

    // Also check messages for acceptance/rejection signals
    if (!newStatus && messages.length > 0) {
      const hasAccepted = messages.some((m: any) =>
        m.description?.includes('ACCEPTED') || m.description?.includes('BILL ACCEPTED')
      );
      const hasRejected = messages.some((m: any) =>
        m.description?.includes('REJECTED') || m.statusCode === 'REJECTED'
      );
      if (hasAccepted && !hasRejected) newStatus = 'accepted';
      else if (hasRejected) newStatus = 'rejected';
    }

    let statusChanged = false;
    let updatedFiling = filing;

    if (newStatus && newStatus !== filing.status) {
      statusChanged = true;

      // Extract rejection reason if rejected
      let rejectionReason: string | undefined;
      if (newStatus === 'rejected') {
        // Collect all rejection-related messages from CBP
        const rejectionMsgs = messages
          .filter((m: any) => m.description?.includes('REJECTED') || m.description?.includes('NOT ON FILE') || m.statusCode === 'REJECTED')
          .map((m: any) => m.description)
          .filter(Boolean);

        // Also include disposition descriptions from the doc status
        const allMsgs = [...new Set(rejectionMsgs)]; // deduplicate
        const rawReason = allMsgs.join(', ') || matchingDoc?.lastEvent?.codeDescription || 'Rejected by CBP';

        // Translate CBP codes into user-friendly messages
        const translatedErrors = translateCBPRejection(rawReason);

        rejectionReason = JSON.stringify({
          summary: rawReason,
          errors: translatedErrors,
        });
      }

      // Extract ISF transaction number
      const isfTxnNumber = messages.find((m: any) => m.ISFTransactionNumber)?.ISFTransactionNumber;

      updatedFiling = await prisma.filing.update({
        where: { id: filing.id },
        data: {
          status: newStatus,
          acceptedAt: newStatus === 'accepted' ? new Date() : undefined,
          // Acceptance clears any prior rejection metadata so the detail page
          // stops surfacing stale "previous rejection" text. History is
          // preserved in FilingStatusHistory.
          rejectedAt: newStatus === 'accepted' ? null
            : newStatus === 'rejected' ? new Date()
            : undefined,
          rejectionReason: newStatus === 'accepted' ? null
            : newStatus === 'rejected' ? (rejectionReason ?? undefined)
            : undefined,
          cbpTransactionId: isfTxnNumber ?? filing.cbpTransactionId ?? undefined,
        },
      });

      // Record status change in history
      const rawSummary = newStatus === 'rejected'
        ? (() => { try { return JSON.parse(rejectionReason || '{}').summary; } catch { return rejectionReason; } })()
        : undefined;

      await recordScoreSnapshot(filing.id, triggerForStatus(newStatus));
      await prisma.filingStatusHistory.create({
        data: {
          filingId: filing.id,
          status: newStatus,
          message: newStatus === 'accepted'
            ? `CBP accepted the ISF filing${isfTxnNumber ? ` (ISF Txn: ${isfTxnNumber})` : ''}`
            : newStatus === 'rejected'
            ? `CBP rejected the ISF filing: ${rawSummary || 'See rejection details'}`
            : `CBP placed filing on hold`,
          ccResponse: { documentStatus: matchingDoc, messages } as any,
          changedById: req.user!.id,
        },
      });

      // Audit log
      const meta = getRequestMeta(req);
      writeAuditLog({
        orgId: req.user!.orgId,
        userId: req.user!.id,
        action: `filing.status_update.${newStatus}`,
        entityType: 'filing',
        entityId: filing.id,
        oldValue: { status: filing.status },
        newValue: { status: newStatus, cbpTransactionId: isfTxnNumber },
        ...meta,
      });
    }

    res.json({
      filing: updatedFiling,
      ccStatus: matchingDoc ?? null,
      messages,
      statusChanged,
      newStatus: statusChanged ? newStatus : null,
      eventSummary: matchingDoc?.eventSummary ?? null,
      lastEvent: matchingDoc?.lastEvent ?? null,
    });
  } catch (err: any) {
    console.error(`[Status Check] Error for filing ${filing.id}:`, err);
    res.status(502).json({
      error: 'Failed to check filing status. Please try again later.',
      message: err.message,
    });
  }
});

// ─── POST /api/v1/filings/check-all-statuses — Bulk poll for all submitted filings ──
router.post('/check-all-statuses', ccApiLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const submittedFilings = await prisma.filing.findMany({
    where: {
      orgId: req.user!.orgId,
      status: 'submitted',
      lastTransmissionId: null, // native filings settle from CBP responses, not CC polling
    },
    orderBy: { submittedAt: 'asc' },
    take: 20, // Limit to avoid overwhelming CC API
  });

  if (submittedFilings.length === 0) {
    res.json({ checked: 0, updated: 0, results: [] });
    return;
  }

  const results: Array<{ filingId: string; bol: string; oldStatus: string; newStatus: string | null; statusChanged: boolean }> = [];

  for (const filing of submittedFilings) {
    try {
      const masterBol = filing.masterBol;
      const houseBol = filing.houseBol;
      if (!masterBol && !houseBol) continue;

      const statusParams: Record<string, string> = {
        manifestType: 'ISF',
        skip: '0',
      };
      if (masterBol) statusParams.masterBOLNumber = masterBol;
      else if (houseBol) statusParams.houseBOLNumber = houseBol;

      const statusResult = await abiGateway.getDocumentStatus(statusParams);
      const documents = statusResult.data?.data ?? [];
      const matchingDoc = documents.find((d: any) =>
        (houseBol && d.bol === houseBol) || (masterBol && d.masterBOL === masterBol)
      ) || documents[0];

      const ccStatus = matchingDoc?.status?.toUpperCase();
      let newStatus: string | null = null;

      if (ccStatus === 'ACCEPTED' || ccStatus === 'BILL ACCEPTED') newStatus = 'accepted';
      else if (ccStatus === 'REJECTED' || ccStatus === 'BILL REJECTED') newStatus = 'rejected';
      else if (ccStatus === 'ON HOLD' || ccStatus === 'HELD') newStatus = 'on_hold';

      if (newStatus && newStatus !== filing.status) {
        await prisma.filing.update({
          where: { id: filing.id },
          data: {
            status: newStatus,
            acceptedAt: newStatus === 'accepted' ? new Date() : undefined,
            // Clear rejection metadata when CBP accepts — see /check-status
            // handler above for the rationale.
            rejectedAt: newStatus === 'accepted' ? null
              : newStatus === 'rejected' ? new Date()
              : undefined,
            rejectionReason: newStatus === 'accepted' ? null
              : newStatus === 'rejected' ? (matchingDoc?.lastEvent?.codeDescription || 'Rejected by CBP')
              : undefined,
            cbpTransactionId: matchingDoc?.ISFTransactionNumber ?? filing.cbpTransactionId ?? undefined,
          },
        });

        await prisma.filingStatusHistory.create({
          data: {
            filingId: filing.id,
            status: newStatus,
            message: `CBP status update: ${newStatus} (auto-check)`,
            ccResponse: matchingDoc as any,
            changedById: req.user!.id,
          },
        });
        await recordScoreSnapshot(filing.id, triggerForStatus(newStatus));

        results.push({
          filingId: filing.id,
          bol: filing.houseBol || filing.masterBol || '',
          oldStatus: filing.status,
          newStatus,
          statusChanged: true,
        });
      } else {
        results.push({
          filingId: filing.id,
          bol: filing.houseBol || filing.masterBol || '',
          oldStatus: filing.status,
          newStatus: null,
          statusChanged: false,
        });
      }

      // Small delay between requests to avoid rate limiting
      await new Promise(r => setTimeout(r, 300));
    } catch (err: any) {
      console.warn(`[Bulk Status Check] Error for filing ${filing.id}:`, err.message);
      results.push({
        filingId: filing.id,
        bol: filing.houseBol || filing.masterBol || '',
        oldStatus: filing.status,
        newStatus: null,
        statusChanged: false,
      });
    }
  }

  const updated = results.filter(r => r.statusChanged).length;
  res.json({ checked: submittedFilings.length, updated, results });
});

// ─── POST /api/v1/filings/:id/duplicate — Clone filing as new draft ──
router.post('/:id/duplicate', filingMutationLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  // Clone all filing data except identity/status fields
  const duplicated = await prisma.filing.create({
    data: {
      orgId: req.user!.orgId,
      createdById: req.user!.id,
      filingType: filing.filingType,
      status: 'draft',
      clientId: filing.clientId,
      importerName: filing.importerName,
      importerNumber: filing.importerNumber,
      consigneeName: filing.consigneeName,
      consigneeNumber: filing.consigneeNumber,
      consigneeAddress: filing.consigneeAddress ?? undefined,
      manufacturer: filing.manufacturer ?? undefined,
      seller: filing.seller ?? undefined,
      buyer: filing.buyer ?? undefined,
      shipToParty: filing.shipToParty ?? undefined,
      containerStuffingLocation: filing.containerStuffingLocation ?? undefined,
      consolidator: filing.consolidator ?? undefined,
      masterBol: '', // Must be unique — user fills in
      houseBol: '',  // Must be unique — user fills in
      scacCode: filing.scacCode,
      vesselName: filing.vesselName,
      voyageNumber: '',  // Different per shipment
      foreignPortOfUnlading: filing.foreignPortOfUnlading,
      placeOfDelivery: filing.placeOfDelivery,
      bondType: filing.bondType,
      bondSuretyCode: filing.bondSuretyCode,
              bondReferenceNumber: filing.bondReferenceNumber,
              houseBillScac: filing.houseBillScac || undefined,
              isfFilerMode: filing.isfFilerMode ?? undefined,
      isf5Data: filing.isf5Data ?? undefined,
      commodities: filing.commodities as any ?? [],
      containers: [], // Different per shipment
      statusHistory: {
        create: {
          status: 'draft',
          message: `Duplicated from filing ${filing.houseBol || filing.masterBol || filing.id.slice(0, 8)}`,
          changedById: req.user!.id,
        },
      },
    },
  });

  const meta = getRequestMeta(req);
  writeAuditLog({
    orgId: req.user!.orgId, userId: req.user!.id,
    action: 'filing.duplicated', entityType: 'filing', entityId: duplicated.id,
    newValue: { sourceFilingId: filing.id, filingType: filing.filingType },
    ...meta,
  });

  await recordScoreSnapshot(duplicated.id, 'created');

  res.status(201).json(duplicated);
});

// ─── POST /api/v1/filings/:id/save-template — Save filing as template ──
router.post('/:id/save-template', filingMutationLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  const filing = await prisma.filing.findFirst({
    where: { id: paramId(req), orgId: req.user!.orgId },
  });

  if (!filing) {
    res.status(404).json({ error: 'Filing not found' });
    return;
  }

  const { name } = req.body;
  if (!name || typeof name !== 'string' || name.trim().length === 0) {
    res.status(400).json({ error: 'Template name is required' });
    return;
  }

  // Extract template-worthy data (exclude BOL, voyage, dates, containers — those change per shipment)
  const templateData = {
    importerName: filing.importerName,
    importerNumber: filing.importerNumber,
    consigneeName: filing.consigneeName,
    consigneeNumber: filing.consigneeNumber,
    consigneeAddress: filing.consigneeAddress,
    manufacturer: filing.manufacturer,
    seller: filing.seller,
    buyer: filing.buyer,
    shipToParty: filing.shipToParty,
    containerStuffingLocation: filing.containerStuffingLocation,
    consolidator: filing.consolidator,
    scacCode: filing.scacCode,
    foreignPortOfUnlading: filing.foreignPortOfUnlading,
    placeOfDelivery: filing.placeOfDelivery,
    bondType: filing.bondType,
    bondSuretyCode: filing.bondSuretyCode,
              bondReferenceNumber: filing.bondReferenceNumber,
              houseBillScac: filing.houseBillScac || undefined,
              isfFilerMode: filing.isfFilerMode ?? undefined,
    isf5Data: filing.isf5Data,
    commodities: filing.commodities,
  };

  const template = await prisma.filingTemplate.create({
    data: {
      orgId: req.user!.orgId,
      createdById: req.user!.id,
      name: name.trim(),
      filingType: filing.filingType,
      templateData: templateData as any,
    },
  });

  const meta = getRequestMeta(req);
  writeAuditLog({
    orgId: req.user!.orgId, userId: req.user!.id,
    action: 'template.created', entityType: 'filing_template', entityId: template.id,
    newValue: { name: template.name, filingType: template.filingType, sourceFilingId: filing.id },
    ...meta,
  });

  res.status(201).json(template);
});

// ─── POST /api/v1/filings/bulk-submit — Submit multiple draft filings ──
router.post('/bulk-submit', filingMutationLimiter, ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { filingIds } = req.body;
    if (!Array.isArray(filingIds) || filingIds.length === 0) {
      res.status(400).json({ error: 'filingIds array is required' });
      return;
    }
    // The versions the list showed: one changed since then is not sent.
    const shown = z.object({ versions: z.record(z.string(), z.number().int()).default({}), editor: z.string().optional() }).safeParse(req.body);
    if (!shown.success) {
      res.status(400).json({ error: 'versions must name a version number per filing' });
      return;
    }

    if (filingIds.length > 20) {
      res.status(400).json({ error: 'Maximum 20 filings per bulk operation' });
      return;
    }

    // Fetch all filings that belong to this org and are in draft status
    const filings = await prisma.filing.findMany({
      where: {
        id: { in: filingIds },
        orgId: req.user!.orgId,
        status: 'draft',
      },
    });

    const results: Array<{
      filingId: string;
      bol: string;
      success: boolean;
      error?: string;
      issues?: Array<{ field: string; message: string }>;
      newStatus?: string;
      /** Another ISF for the bill was sent: the screen asks for the reason. */
      sameBill?: { matches: unknown; total: unknown; earlier?: boolean };
      /** What the client's file says against it: the screen asks whether to send anyway. */
      warnings?: unknown;
      /** The refusal by name, such as APPROVAL_NEEDED: the screen then asks for approval. */
      code?: string;
    }> = [];

    // Each filing goes through the same service as the single Submit button
    // (validation, billing gate, create + transmit, history, notifications),
    // so bulk can never mark a filing submitted without transmitting it.
    const meta = getRequestMeta(req);
    for (const filing of filings) {
      const bol = filing.houseBol || filing.masterBol || filing.id.slice(0, 8);
      try {
        const outcome = await submitFilingToCBP({ filingId: filing.id, orgId: req.user!.orgId, userId: req.user!.id, requestMeta: meta, opened: { version: shown.data.versions[filing.id], editor: shown.data.editor }, sendAs: sendAsOf(req, 'BULK') });
        const body = outcome.body as {
          filing?: { status?: string }; error?: string; code?: string; matches?: unknown; total?: unknown; warnings?: unknown;
          issues?: Array<{ field: string; message: string }>;
          validationErrors?: Array<{ field: string; message: string; severity?: string }>;
        } | undefined;
        const issues = (body?.issues ?? body?.validationErrors?.filter((e) => e.severity === 'critical'))?.map(({ field, message }) => ({ field, message }));
        const status = body?.filing?.status;
        const ok = outcome.httpStatus < 300 && status === 'submitted';
        results.push(ok
          ? { filingId: filing.id, bol, success: true, newStatus: 'submitted' }
          : { filingId: filing.id, bol, success: false, error: body?.error ?? (status ? `CBP gateway returned ${status}` : `HTTP ${outcome.httpStatus}`), ...(issues?.length && { issues }), ...(body?.code === 'SAME_BILL_LIVE' && { sameBill: { matches: body.matches, total: body.total } }), ...(body?.code === 'EARLIER_SEND_UNKNOWN' && { sameBill: { matches: body.matches, total: body.total, earlier: true } }), ...(body?.code === 'CBP_WARNINGS_UNACKNOWLEDGED' && { warnings: body.warnings }), ...(body?.code && { code: body.code }), newStatus: status });
        // A missing card stops the batch: every remaining filing would fail the same way.
        if (outcome.httpStatus === 402) break;

        // Rate limit: wait 500ms between gateway calls
        if (filings.indexOf(filing) < filings.length - 1) {
          await new Promise(r => setTimeout(r, 500));
        }
      } catch (err: any) {
        results.push({ filingId: filing.id, bol, success: false, error: err.message });
      }
    }

    // Track IDs that weren't found (either not in org or not draft)
    const processedIds = new Set(filings.map(f => f.id));
    const skipped = filingIds.filter(id => !processedIds.has(id));

    res.json({
      submitted: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
      skipped: skipped.length,
      results,
      skippedIds: skipped,
    });
  } catch (err: any) {
    console.error('[BulkSubmit] Error:', err.message);
    res.status(500).json({ error: 'Bulk submission failed' });
  }
});

// ─── POST /api/v1/filings/bulk-delete — Delete multiple draft filings ──
router.post('/bulk-delete', filingMutationLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { filingIds } = req.body;
    if (!Array.isArray(filingIds) || filingIds.length === 0) {
      res.status(400).json({ error: 'filingIds array is required' });
      return;
    }

    if (filingIds.length > 50) {
      res.status(400).json({ error: 'Maximum 50 filings per bulk delete' });
      return;
    }

    const outcomes: Array<Deleted | 'failed'> = [];
    for (const id of new Set(filingIds)) outcomes.push(await deleteDraft('filing', String(id), { orgId: req.user!.orgId, userId: req.user!.id, ...getRequestMeta(req) }).catch((err) => {
      logger.error({ err, filingId: id }, '[BulkDelete] One draft could not be deleted');
      return 'failed' as const;
    }));

    res.json({
      deleted: outcomes.filter((o) => o === 'deleted').length,
      wereSent: outcomes.filter((o) => o === 'was_sent' || o === 'entry_was_sent').length,
      requested: filingIds.length,
    });
  } catch (err: any) {
    console.error('[BulkDelete] Error:', err.message);
    res.status(500).json({ error: 'Bulk delete failed' });
  }
});

export default router;
