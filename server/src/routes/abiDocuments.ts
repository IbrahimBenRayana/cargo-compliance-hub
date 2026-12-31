import { acknowledged } from '../services/clients/readiness.js';
import { notOurs } from '../services/clients/clients.js';
import { Router, type NextFunction, type Response } from 'express';
import { env } from '../config/env.js';
import { seesRollout } from '../services/rollout.js';
import { buildNativeRelease, giveUpRelease } from '../services/cbp/nativeRelease.js';
import { editBreaksRelease, numberHeld, RELEASE_LOCKED } from '../services/cbp/releaseHold.js';
import { RELEASE_FIELDS, releaseView } from '../services/cbp/releaseView.js';
import { sendReleaseToCBP } from '../services/releaseWrite.js';
import { answeredAfterAll, isOverdue } from '../services/cbp/unanswered.js';
import { loadOrgCbpConfig } from '../services/cbp/filerIdentity.js';
import { pgaTimeline } from '../services/cbp/pgaStatus.js';
import { buildNativeEntry } from '../services/cbp/nativeEntry.js';
import { ch99Semantics } from '../abi-engine/duty/rateExpression.js';
import { ch99SearchWhere, rankCh99Results } from '../abi-engine/payload/ch99.js';
import { prisma } from '../config/database.js';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { requireVerifiedEmail } from '../middleware/requireVerifiedEmail.js';
import { requireMfaEnrolled } from '../middleware/requireMfaEnrolled.js';
import { requireCapability } from '../middleware/requireCapability.js';
import { CAPABILITIES } from '../config/plans.js';
import { billShipment } from '../services/shipmentBilling.js';
import { ccApiLimiter } from '../middleware/rateLimiter.js';
import {
  abiDocumentBodySchema,
  saveABIDocumentSchema,
  draftSaveMessage,
  updateABIDocumentSchema,
  listABIDocumentsQuerySchema,
} from '../schemas/abiDocument.js';
import {
  mapABIDocumentToCC,
  buildSendPayload,
  canonicaliseEntryNumber,
  prefillFromFiling,
  prefillFromManifestQuery,
  extractCCErrorMessage,
  extractDenormFromPayload,
} from '../services/abiDocumentMapper.js';
import { sanitizeErrorMessage } from '../services/errorTranslator.js';
import { createAbiDocumentForOrg, sendAbiDocumentToCBP, isEntryEditable, notEditableReason, reopenRejectedReplace } from '../services/abiWrite.js';
import { transmitEntryNative } from '../services/cbp/nativeEntry.js';
import { pgaSaveRefusal } from '../services/pga/index.js';
import { notify } from '../services/notifications.js';
import { writeAuditLog, getRequestMeta } from '../services/auditLog.js';
import { editRecord, isStale, STALE, STALE_SEND } from '../services/editRecord.js';
import { deleteDraft, WAS_SENT } from '../services/deleteDraft.js';
import logger from '../config/logger.js';
import { runSinglePoll, pollABIDocumentStatus } from '../services/abiPolling.js';
import { estimateDutyForBody } from '../services/dutyEstimate.js';
import { convertInvoiceValuesToUsd } from '../services/cbp/currency.js';
import type { AbiDocumentBody } from '../services/abi/types.js';
import { loadHtsUnits } from '../abi-engine/refdata/htsUnits.js';
import { DbHtsRateSource } from '../abi-engine/refdata/dbRateSource.js';
import {
  drawEntryNumber,
  validateEntryNumber,
  EntryNumberDrawError,
} from '../services/entryNumberBlocks.js';
import { renderEntry7501Pdf } from '../services/entryPdf.js';
import { contentDispositionAttachment } from '../utils/httpHeaders.js';
import { stampIorAttestation } from '../services/abi/iorAttestation.js';
import { rememberImporter } from '../services/importerProfiles.js';
import {
  parseLineImportCsv,
  LINE_IMPORT_TEMPLATE,
  MAX_IMPORT_ROWS,
} from '../services/lineImport.js';
import { sendAsOf } from './sendAs.js';

const router = Router();
const loadUnits = (htsNumbers: string[]) => loadHtsUnits(prisma.htsRateLine, htsNumbers);
router.use(authMiddleware);
// ABI Entry (7501/3461) is gated to the ISF+Entry and Complete tiers. ISF-only
// orgs get 403 feature_not_in_plan on every route here (the UI also hides it).
router.use(requireCapability(CAPABILITIES.ABI_ENTRY));

// ── Helpers ─────────────────────────────────────────────

/**
 * Extract denormalised columns from a (possibly partial) payload so they
 * can be persisted alongside the JSON blob for list filtering / search.
 */
/**
 * Extract a human-readable error message from a CC non-2xx response.
 * CC's 422 body shape: `{ errors: { "Entry: 1": { entry: [...], manifests: {...} } }, message }`.
 * CC's 500 body shape: `{ details: { code, name }, message }`.
 * Falls back to the bare HTTP status if no structured message is present.
 */
// extractCCErrorMessage + extractDenormFromPayload moved to
// ../services/abiDocumentMapper.ts (shared with the ABI write services).

/**
 * Shallow-merge top-level keys. Nested arrays/objects are replaced wholesale
 * by the incoming payload (callers who want finer merging should do it
 * client-side and POST the final shape).
 */
function mergePayload(existing: any, incoming: any): any {
  return { ...(existing ?? {}), ...(incoming ?? {}) };
}


// ── POST / — Create DRAFT locally ──────────────────────

router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = saveABIDocumentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: draftSaveMessage(parsed.error), details: parsed.error.flatten() });
    return;
  }
  const wrong = await notOurs(prisma, req.user!.orgId, parsed.data.clientId);
  if (wrong) {
    res.status(wrong.status).json(wrong.body);
    return;
  }
  const pgaRefusal = pgaSaveRefusal(parsed.data.payload, !!req.user?.isPlatformAdmin);
  if (pgaRefusal) {
    res.status(pgaRefusal.httpStatus).json(pgaRefusal.body);
    return;
  }
  const outcome = await createAbiDocumentForOrg({
    data: parsed.data,
    orgId: req.user!.orgId,
    userId: req.user!.id,
    attestedBy: req.user!,
  });
  res.status(outcome.httpStatus).json(outcome.body);
});

/** An accepted entry whose replacement CBP rejected lists as rejected: CBP may no longer hold it. */
function entryStatusWhere(statuses: string[]) {
  const plain = { status: { in: statuses } };
  const [accepted, rejected] = [statuses.includes('ACCEPTED'), statuses.includes('REJECTED')];
  if (accepted === rejected) return plain;
  const uncertain = { status: 'ACCEPTED', onFileUncertain: true };
  return accepted ? { ...plain, NOT: uncertain } : { OR: [plain, uncertain] };
}

// ── GET / — List with filters + pagination ─────────────

router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = listABIDocumentsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query params', details: parsed.error.flatten() });
    return;
  }

  const { status, mbolNumber, entryNumber, filingId, skip, take } = parsed.data;
  const where: any = { orgId: req.user!.orgId };
  if (status) Object.assign(where, entryStatusWhere(status));
  if (filingId) where.filingId = filingId;
  if (mbolNumber) where.mbolNumber = { contains: mbolNumber, mode: 'insensitive' };
  if (entryNumber) where.entryNumber = { contains: entryNumber, mode: 'insensitive' };

  const [total, docs] = await Promise.all([
    prisma.abiDocument.count({ where }),
    prisma.abiDocument.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      include: {
        user: { select: { firstName: true, lastName: true, email: true } },
        cargoRelease: { select: RELEASE_FIELDS },
      },
    }),
  ]);

  res.json({
    data: docs.map((d) => ({ ...d, cargoRelease: releaseView(d.cargoRelease) })),
    pagination: { total, skip, take, totalPages: Math.ceil(total / take) },
  });
});

// ── GET /facets — status counts for the list's tabs ────────────────
// Counts follow the search but not the open tab, so every tab's number
// matches what it opens. Registered BEFORE /:id.
router.get('/facets', async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = listABIDocumentsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query params', details: parsed.error.flatten() });
    return;
  }
  const { mbolNumber, entryNumber } = parsed.data;
  const where: any = { orgId: req.user!.orgId };
  if (mbolNumber) where.mbolNumber = { contains: mbolNumber, mode: 'insensitive' };
  if (entryNumber) where.entryNumber = { contains: entryNumber, mode: 'insensitive' };
  const rows = await prisma.abiDocument.groupBy({ by: ['status', 'onFileUncertain'], where, _count: { _all: true } });
  const status: Record<string, number> = {};
  for (const r of rows) {
    const shown = r.status === 'ACCEPTED' && r.onFileUncertain ? 'REJECTED' : r.status;
    status[shown] = (status[shown] ?? 0) + r._count._all;
  }
  res.set('Cache-Control', 'private, no-store').json({ status });
});

// ── GET /overlay-hts?q= — Chapter 99 overlay subheading lookup ─────
//
// Section 301/232/reciprocal duties are declared as a ch.99 subheading
// alongside the base classification. This searches the ingested USITC
// chapter-99 lines by code or description so a filer picks a real
// subheading with its actual rate expression, instead of typing one from
// memory.
//
// Deliberately NOT an "HTS 8507.60 from CN needs 9903.88.01" recommender:
// that mapping lives in USTR action/exclusion lists we do not ingest, and
// guessing it would be worse than useless on an entry summary.
//
// Registered BEFORE /:id so the static path isn't captured as an id.

router.get('/overlay-hts', async (req: AuthRequest, res: Response): Promise<void> => {
  const where = ch99SearchWhere(typeof req.query.q === 'string' ? req.query.q : '');
  if (!where) {
    res.json({ data: [] });
    return;
  }
  const rows = await prisma.htsRateLine.findMany({
    where,
    select: { htsNumber: true, generalRate: true, description: true },
    orderBy: { htsNumber: 'asc' },
    take: 500,
  });

  res.json({
    // 8-digit headings only: CERT accepts ch.99 numbers at 8 digits.
    data: rankCh99Results(rows.filter((r) => r.htsNumber.length === 8), 25)
      .map((r) => ({
        htsNumber: r.htsNumber,
        rate: r.generalRate,
        semantics: ch99Semantics(r.htsNumber, r.generalRate),
        description: r.description,
      })),
  });
});

// ── GET /hts-units?hts= — CBP's reporting units for HTS numbers ────
// Comma-separated 10-digit numbers, for the quantity fields' labels. null:
// the tariff's unit is not known, so the filer types it. BEFORE /:id.

router.get('/hts-units', async (req: AuthRequest, res: Response): Promise<void> => {
  const asked = (typeof req.query.hts === 'string' ? req.query.hts : '').split(',').filter((n) => /^\d{10}$/.test(n)).slice(0, 200);
  res.json({ data: Object.fromEntries(await loadUnits(asked)) });
});

// ── GET /line-import-template — CSV template for bulk line import ──
// Registered BEFORE /:id so the static path isn't captured as an id.

router.get('/line-import-template', (_req: AuthRequest, res: Response): void => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', contentDispositionAttachment('mycargolens-line-import-template.csv'));
  // BOM so Excel opens it as UTF-8.
  res.send('﻿' + LINE_IMPORT_TEMPLATE);
});

// ── GET /:id — Detail (org-scoped) ─────────────────────

router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const doc = await prisma.abiDocument.findFirst({
    where: { id, orgId: req.user!.orgId },
    include: {
      user: { select: { firstName: true, lastName: true, email: true } },
      filing: { select: { id: true, masterBol: true, filingType: true, status: true } },
      manifestQuery: { select: { id: true, bolNumber: true, status: true } },
      cargoRelease: { select: RELEASE_FIELDS },
    },
  });

  if (!doc) {
    res.status(404).json({ error: 'ABI document not found' });
    return;
  }

  const release = releaseView(doc.cargoRelease);
  const number = (doc.entryNumber ?? '').replace(/-/g, '').toUpperCase();
  res.json({ data: { ...doc, cargoRelease: release && { ...release, numberLocked: !release.locksEntry && await numberHeld(release.id, number) } } });
});

// ── PATCH /:id — Update DRAFT ──────────────────────────

router.patch('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const { orgId } = req.user!;
  const parsed = updateABIDocumentSchema.safeParse(req.body);
  let entryNumber: string | undefined;
  try {
    const saved = await editRecord('abi_documents', id, orgId, req.body, async (db) => {
      const existing = await db.abiDocument.findFirst({ where: { id, orgId } });
      if (!existing) {
        return { status: 404, body: { error: 'ABI document not found' } };
      }
      if (!isEntryEditable(existing)) {
        return { status: 400, body: { error: notEditableReason(existing) } };
      }
      if (!parsed.success) {
        return { status: 400, body: { error: draftSaveMessage(parsed.error), details: parsed.error.flatten() } };
      }
      if (isStale(req.body, existing)) {
        return { status: 409, body: STALE };
      }
      const pgaRefusal = pgaSaveRefusal(parsed.data.payload, !!req.user?.isPlatformAdmin);
      if (pgaRefusal) return { status: pgaRefusal.httpStatus, body: pgaRefusal.body };
      const wrong = await notOurs(db, orgId, parsed.data.clientId);
      if (wrong) return { status: wrong.status, body: wrong.body };
      const unstamped = mergePayload(existing.payload, parsed.data.payload);
      if (await editBreaksRelease(db, id, existing.payload, unstamped)) return { status: 409, body: RELEASE_LOCKED };
      const merged = stampIorAttestation(existing.payload as { ior?: unknown } | null, unstamped, req.user!);
      entryNumber = merged.entryNumber;
      return { doc: await db.abiDocument.update({ where: { id }, data: { payload: merged, clientId: parsed.data.clientId, ...extractDenormFromPayload(merged) } }) };
    });
    if (!saved.doc) {
      res.status(saved.status).json(saved.body);
      return;
    }
    // Saved importers: remember a completed declaration for the next entry.
    rememberImporter(orgId, (saved.doc.payload as { ior?: never }).ior, req.user!).catch((err) =>
      logger.warn({ err, docId: id }, '[AbiDocuments] saving the importer profile failed')
    );
    res.json({ data: saved.doc });
  } catch (err) {
    // The only unique column a save writes is the entry number.
    if ((err as { code?: string }).code !== 'P2002') throw err;
    res.status(409).json({
      error: `Not saved. Entry number ${entryNumber} is already on another entry.`,
      code: 'ENTRY_NUMBER_TAKEN',
    });
  }
});

// ── DELETE /:id — a draft that was never sent ────────────────────

router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await deleteDraft('abi_document', String(req.params.id), { orgId: req.user!.orgId, userId: req.user!.id, ...getRequestMeta(req) });
  if (outcome === 'not_found') res.status(404).json({ error: 'ABI document not found' });
  else if (outcome === 'not_a_draft') res.status(400).json({ error: 'Only a draft can be deleted.' });
  else if (outcome === 'was_sent') res.status(409).json(WAS_SENT);
  else res.status(204).end();
});

// ── POST /:id/send — Transmit to CC ────────────────────

// ── POST /draw-entry-number — Assign the next number from the org's block ──
//
// Atomic: the service's UPDATE…RETURNING serialises concurrent draws, so
// two operators filing at once can never receive the same entry number.
// Drawn numbers are consumed even if the draft is later abandoned —
// burning a number is correct filer behaviour; re-issuing one never is.

router.post('/draw-entry-number', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const drawn = await drawEntryNumber(req.user!.orgId);
    await writeAuditLog({
      orgId: req.user!.orgId,
      userId: req.user!.id,
      action: 'entry_number.draw',
      entityType: 'entry_number_block',
      entityId: drawn.blockId,
      newValue: { entryNumber: drawn.entryNumber, remaining: drawn.remaining },
      ...getRequestMeta(req),
    });
    res.json({ data: drawn });
  } catch (err) {
    if (err instanceof EntryNumberDrawError) {
      res.status(err.code === 'not_copied' ? 503 : 409).json({ error: err.message, code: err.code });
      return;
    }
    logger.error({ err }, '[AbiDocuments] entry number draw failed');
    res.status(500).json({ error: 'Failed to draw an entry number' });
  }
});

// ── POST /validate-entry-number — Check-digit validation for typed numbers ──

router.post('/validate-entry-number', (req: AuthRequest, res: Response): void => {
  const raw = typeof req.body?.entryNumber === 'string' ? req.body.entryNumber : '';
  if (!raw || raw.length > 20) {
    res.status(400).json({ error: 'entryNumber (string, ≤20 chars) is required' });
    return;
  }
  res.json({ data: validateEntryNumber(raw) });
});

// ── POST /:id/estimate-duty — Transmit-time duty & fee preview ──
//
// Prices the CURRENT draft payload on the native pipeline (migrate →
// duty engine over ingested USITC rates). No external call, no state
// change, no billing. Incomplete drafts return 200 with
// `{ estimable: false, issues }` — the wizard renders what's missing;
// only a missing document is an error.

router.post('/:id/estimate-duty', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const doc = await prisma.abiDocument.findFirst({
    where: { id, orgId: req.user!.orgId },
    select: { id: true, payload: true },
  });
  if (!doc) {
    res.status(404).json({ error: 'ABI document not found' });
    return;
  }

  const result = await estimateDutyForBody(
    doc.payload,
    new DbHtsRateSource(prisma.htsRateLine),
    { convertToUsd: convertInvoiceValuesToUsd, loadUnits },
  );
  res.json({ data: result });
});

// ── Bulk invoice-line import ───────────────────────────────────────
//
// GET  /line-import-template     — the CSV template (opens in Excel)
// POST /:id/import-lines         — { invoiceIndex, csv, dryRun? }
//
// dryRun validates and returns the row report without touching the
// draft; the real run appends only the valid rows (invalid ones come
// back per-row so the user fixes the sheet, never loses it). Imported
// items pass the same schema as hand-typed ones.

// NOTE: the template route is registered near the top of this file
// (before GET /:id) so the static path isn't captured as an :id.

router.post('/:id/import-lines', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { csv, invoiceIndex = 0, dryRun = false } = req.body ?? {};

  if (typeof csv !== 'string' || csv.length === 0) {
    res.status(400).json({ error: 'csv (string) is required' });
    return;
  }
  if (csv.length > 1_000_000) {
    res.status(400).json({ error: 'CSV too large (1 MB max)' });
    return;
  }
  if (!Number.isInteger(invoiceIndex) || invoiceIndex < 0) {
    res.status(400).json({ error: 'invoiceIndex must be a non-negative integer' });
    return;
  }

  const doc = await prisma.abiDocument.findFirst({
    where: { id, orgId: req.user!.orgId },
  });
  if (!doc) {
    res.status(404).json({ error: 'ABI document not found' });
    return;
  }
  if (doc.status !== 'DRAFT') {
    res.status(400).json({ error: `Cannot import lines into a ${doc.status} document` });
    return;
  }

  const result = parseLineImportCsv(csv);

  if (dryRun) {
    res.json({
      data: {
        dryRun: true,
        validRows: result.items.length,
        totalRows: result.totalRows,
        errors: result.errors,
        maxRows: MAX_IMPORT_ROWS,
        // Full validated items: the wizard applies them through its own
        // local state + autosave (its array-replacement merge would
        // clobber a server-side append), so it needs everything.
        items: result.items,
      },
    });
    return;
  }

  if (result.items.length === 0) {
    res.status(422).json({
      error: 'No valid rows to import',
      data: { validRows: 0, totalRows: result.totalRows, errors: result.errors },
    });
    return;
  }

  // Append valid items to the target invoice inside the stored payload.
  const saved = await editRecord('abi_documents', doc.id, doc.orgId, req.body, async (db) => {
    const now = await db.abiDocument.findFirst({ where: { id: doc.id, status: 'DRAFT' } });
    if (!now) {
      return { status: 409, body: { error: 'This entry is not a draft any more, so no lines were imported.' } };
    }
    const payload: any = now.payload ?? {};
    const manifest = Array.isArray(payload.manifest) && payload.manifest[0] ? payload.manifest[0] : null;
    const invoice = manifest?.invoices?.[invoiceIndex];
    if (!invoice) {
      return { status: 400, body: {
        error: `Invoice ${invoiceIndex + 1} does not exist on this draft yet — add the invoice header in the wizard first.`,
      } };
    }
    invoice.items = [...(Array.isArray(invoice.items) ? invoice.items : []), ...result.items];
    return { doc: await db.abiDocument.update({ where: { id: doc.id }, data: { payload, ...extractDenormFromPayload(payload) } }) };
  });
  if (!saved.doc) {
    res.status(saved.status).json(saved.body);
    return;
  }

  await writeAuditLog({
    orgId: req.user!.orgId,
    userId: req.user!.id,
    action: 'abi_document.import_lines',
    entityType: 'abi_document',
    entityId: doc.id,
    newValue: { imported: result.items.length, rejected: result.errors.length, invoiceIndex },
    ...getRequestMeta(req),
  });

  res.json({
    data: {
      dryRun: false,
      imported: result.items.length,
      totalRows: result.totalRows,
      errors: result.errors,
      doc: saved.doc,
    },
  });
});

// ── GET /:id/pdf — CBP Form 7501-format PDF ────────────────────────
//
// The record document (banks, auditors, drawback, 19 CFR 163 retention).
// Non-accepted statuses render with a diagonal watermark; CANCELLED is
// refused — a PDF of a cancelled entry is a document waiting to mislead.

router.get('/:id/pdf', async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const doc = await prisma.abiDocument.findFirst({
    where: { id, orgId: req.user!.orgId },
    include: { organization: { select: { name: true, address: true, phone: true } } },
  });
  if (!doc) {
    res.status(404).json({ error: 'ABI document not found' });
    return;
  }
  if (doc.status === 'CANCELLED') {
    res.status(409).json({ error: 'This entry was cancelled — no 7501 can be produced for it.' });
    return;
  }

  try {
    const estimate = await estimateDutyForBody(doc.payload, new DbHtsRateSource(prisma.htsRateLine), { convertToUsd: convertInvoiceValuesToUsd, loadUnits });
    // The value blocks show dollars: the same CBP-rate conversion the duty uses.
    // A currency that cannot be converted prints as entered (the estimate
    // then shows dashes and its issue).
    const pdfBody = await convertInvoiceValuesToUsd(doc.payload as unknown as AbiDocumentBody)
      .then((c) => c.body)
      .catch(() => doc.payload);
    // Rate column text: exact 10-digit rate line, falling back to the
    // 8-digit parent — same resolution DbHtsRateSource uses.
    const rateText = async (hts: string): Promise<string | null> => {
      const flat = hts.replace(/\D/g, '');
      let row = await prisma.htsRateLine.findUnique({ where: { htsNumber: flat }, select: { generalRate: true } });
      if (!row && flat.length === 10) {
        row = await prisma.htsRateLine.findUnique({ where: { htsNumber: flat.slice(0, 8) }, select: { generalRate: true } });
      }
      return row?.generalRate || null;
    };

    const buffer = await renderEntry7501Pdf({
      doc: { id: doc.id, status: doc.status, onFileUncertain: doc.onFileUncertain, entryNumber: doc.entryNumber, sentAt: doc.sentAt },
      body: pdfBody,
      estimate,
      rateText,
      orgName: doc.organization.name,
      filer: { name: doc.organization.name, address: doc.organization.address, phone: doc.organization.phone, filerCode: (await loadOrgCbpConfig(doc.orgId))?.filerCode ?? null },
    });

    const filename = `7501-${(doc.entryNumber ?? doc.id.slice(0, 8)).replace(/[^A-Za-z0-9-]/g, '')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDispositionAttachment(filename));
    res.send(buffer);
  } catch (err) {
    logger.error({ err, docId: id }, '[AbiDocuments] 7501 PDF render failed');
    res.status(500).json({ error: 'Failed to generate the 7501 PDF' });
  }
});

// ─── POST /:id/preflight — would CBP accept this entry? ──────────
// Runs the full native build (filer identity, currency conversion, CATAIR
// build and the engine's validator) without claiming or sending anything,
// so the review step can show every issue before the user transmits.
router.post('/:id/preflight', async (req: AuthRequest, res: Response): Promise<void> => {
  const doc = await prisma.abiDocument.findFirst({ where: { id: String(req.params.id), orgId: req.user!.orgId }, select: { cbpState: true } });
  if (!doc) {
    res.status(404).json({ error: 'Entry not found' });
    return;
  }
  const built = await buildNativeEntry({
    docId: String(req.params.id),
    orgId: req.user!.orgId,
    userId: req.user!.id,
    action: doc.cbpState === 'ON_FILE' ? 'REPLACE' : 'ADD',
    requireUsAttestation: true,
    // CustomsCity sends do not ask about the client's file.
    withoutClientFile: (await loadOrgCbpConfig(req.user!.orgId))?.gateway === 'CC',
  });
  if (!built.ok) {
    // Nobody tried to send it here.
    const { error } = built.body as { error?: string };
    res.json({ ready: false, ...built.body, ...(error && { error: error.replace(/^Not sent\. /, '') }) });
    return;
  }
  res.json({ ready: true, filerCode: built.filerCode, releaseRequested: built.releaseRequested, conversions: built.conversions, warnings: built.warnings });
});

router.post('/:id/send', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const outcome = await sendAbiDocumentToCBP({
    docId: id,
    orgId: req.user!.orgId,
    userId: req.user!.id,
    requestMeta: getRequestMeta(req),
    acknowledgeWarnings: acknowledged(req.body?.acknowledgeWarnings),
    duplicateReason: req.body?.duplicateReason,
    opened: req.body,
    requireUsAttestation: true,
    sendAs: sendAsOf(req),
  });
  res.status(outcome.httpStatus).json(outcome.body);
});

// ── /:id/release — A cargo release before the summary (docs/specs/release-first.md) ──
const releaseFirst = (req: AuthRequest, res: Response, next: NextFunction): void => {
  if (seesRollout(env.RELEASE_FIRST, !!req.user?.isPlatformAdmin)) next();
  else res.status(404).json({ error: 'Not found' });
};

/** Would it go, and with which warnings? Sends nothing. */
router.post('/:id/release/preflight', releaseFirst, async (req: AuthRequest, res: Response): Promise<void> => {
  const built = await buildNativeRelease({ docId: String(req.params.id), orgId: req.user!.orgId, userId: req.user!.id, requireUsAttestation: true });
  if (built.ok) res.json({ ready: true, filerCode: built.filerCode, conversions: built.conversions, warnings: built.warnings });
  else if (built.httpStatus === 404) res.status(404).json(built.body);
  else res.json({ ready: false, ...built.body });
});

router.post('/:id/release', releaseFirst, ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await sendReleaseToCBP({
    docId: String(req.params.id), orgId: req.user!.orgId, userId: req.user!.id,
    acknowledgeWarnings: acknowledged(req.body?.acknowledgeWarnings),
    duplicateReason: req.body?.duplicateReason,
    opened: req.body,
    sendAs: sendAsOf(req),
  });
  res.status(outcome.httpStatus).json(outcome.body);
});

// Not behind the switch: turning that off must not leave an entry waiting for a release nobody can send.
router.post('/:id/release/give-up', requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await giveUpRelease({ docId: String(req.params.id), orgId: req.user!.orgId, userId: req.user!.id, ...getRequestMeta(req) });
  res.status(outcome.httpStatus).json(outcome.body);
});

// ── POST /:id/cbp-action — Replace or delete the summary CBP holds ──
//
// Native entries only. REPLACE sends the entry's current data as an AE
// replace; DELETE asks CBP to delete the summary. CBP's AX settles both.
router.post('/:id/cbp-action', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const action = req.body?.action;
  if (action !== 'REPLACE' && action !== 'DELETE') {
    res.status(400).json({ error: "action must be 'REPLACE' or 'DELETE'" });
    return;
  }
  const doc = await prisma.abiDocument.findFirst({ where: { id: String(req.params.id), orgId: req.user!.orgId }, select: { version: true, lastEditor: true } });
  if (doc && isStale(req.body, doc)) {
    res.status(409).json(STALE_SEND);
    return;
  }
  const outcome = await transmitEntryNative({
    docId: String(req.params.id), orgId: req.user!.orgId, userId: req.user!.id, action, checkedVersion: doc?.version,
    acknowledgeWarnings: acknowledged(req.body?.acknowledgeWarnings),
    duplicateReason: req.body?.duplicateReason,
    requireUsAttestation: true,
    sendAs: sendAsOf(req),
  });
  res.status(outcome.httpStatus).json(outcome.body);
});

// ── POST /:id/reopen-rejected — Edits from a rejected replace, back to fix ──
router.post('/:id/reopen-rejected', async (req: AuthRequest, res: Response): Promise<void> => {
  const outcome = await reopenRejectedReplace({ docId: String(req.params.id), orgId: req.user!.orgId });
  res.status(outcome.httpStatus).json(outcome.body);
});

// ── GET /:id/cbp — Every transmission to CBP and CBP's answers ──
router.get('/:id/cbp', async (req: AuthRequest, res: Response): Promise<void> => {
  const entry = await prisma.abiDocument.findFirst({
    where: { id: String(req.params.id), orgId: req.user!.orgId },
    select: {
      id: true, status: true, cbpState: true, pendingAction: true, entryNumber: true,
      entrySummaryStatus: true, cargoReleaseStatus: true, releaseRequested: true, onFileUncertain: true, pgaSummary: true,
      // Sent before the summary; null for an entry filed together with its release.
      cargoRelease: { select: RELEASE_FIELDS },
    },
  });
  if (!entry) {
    res.status(404).json({ error: 'Entry not found' });
    return;
  }
  const transmissions = await prisma.cbpTransmission.findMany({
    where: {
      orgId: req.user!.orgId,
      OR: [{ entityType: 'abi_document', entityId: entry.id }, ...(entry.cargoRelease ? [{ entityType: 'cargo_release', entityId: entry.cargoRelease.id }] : [])],
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, environment: true, application: true, action: true, filerCode: true, status: true,
      sentAt: true, respondedAt: true, createdAt: true, lastError: true,
      inbound: { orderBy: [{ receivedAt: 'asc' }, { part: 'asc' }], select: { id: true, application: true, receivedAt: true, parsed: true, matchedEntityType: true } },
    },
  });
  // A cancelled entry is no longer waiting for an answer.
  const live = entry.status !== 'CANCELLED';
  res.json({ entry: { ...entry, cargoRelease: releaseView(entry.cargoRelease) }, transmissions: transmissions.map((t) => ({ ...t, overdue: live && isOverdue(t), answeredAfterAll: answeredAfterAll(t) })) });
});

// ── GET /:id/pga-status — FDA (and other agency) statuses CBP passed on ──
router.get('/:id/pga-status', async (req: AuthRequest, res: Response): Promise<void> => {
  const entry = await prisma.abiDocument.findFirst({ where: { id: String(req.params.id), orgId: req.user!.orgId }, select: { id: true } });
  if (!entry) {
    res.status(404).json({ error: 'Entry not found' });
    return;
  }
  const events = await prisma.pgaStatusEvent.findMany({ where: { abiDocumentId: entry.id, orgId: req.user!.orgId }, orderBy: { actionAt: 'asc' } });
  res.json(pgaTimeline(events));
});

// ── POST /:id/poll — Manual re-poll ────────────────────

router.post('/:id/poll', ccApiLimiter, requireVerifiedEmail, requireMfaEnrolled, async (req: AuthRequest, res: Response): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const doc = await prisma.abiDocument.findFirst({
    where: { id, orgId: req.user!.orgId },
  });
  if (!doc) {
    res.status(404).json({ error: 'ABI document not found' });
    return;
  }

  // Native entries need no polling: CBP's answers arrive on our queue and
  // settle the entry as they land (audit FNA-12).
  if (doc.lastTransmissionId) {
    res.status(400).json({ error: 'This entry updates automatically as CBP answers.', code: 'NATIVE_NO_POLL' });
    return;
  }
  if (doc.status !== 'SENT' && doc.status !== 'SENDING') {
    res.status(400).json({ error: `Cannot poll document in status ${doc.status}` });
    return;
  }

  try {
    await runSinglePoll({
      docId: doc.id,
      orgId: req.user!.orgId,
      userId: req.user!.id,
      entryType: doc.entryType as '01' | '11' | '86',
      entryNumber: doc.entryNumber,
      mbolNumber: doc.mbolNumber,
    });

    const refreshed = await prisma.abiDocument.findFirst({
      where: { id: doc.id },
    });
    res.json({ data: refreshed });
  } catch (err: any) {
    logger.error({ err, docId: doc.id }, 'Manual ABI poll failed');
    res.status(502).json({ error: sanitizeErrorMessage(err.message || 'Failed to poll CBP filing system') });
  }
});

export default router;
