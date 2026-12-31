/**
 * Document extraction routes (docs/specs/document-extraction.md, "API").
 *
 *   POST   /api/v1/extractions                              upload documents, start reading
 *   GET    /api/v1/extractions                              reviews that can be opened again (the caller's, or a filing's)
 *   GET    /api/v1/extractions/:id                          status and, when ready, the proposals
 *   GET    /api/v1/extractions/:id/documents/:docId/pages/:n  a page image, for showing a value's source
 *   POST   /api/v1/extractions/:id/decisions                what the user accepted; attaches the files to a filing
 *   DELETE /api/v1/extractions/:id                          discard, with its files (not once applied to a filing)
 *
 * Behind DOC_EXTRACTION: when the caller does not see the rollout every route
 * answers 404, as if it did not exist. No route here writes a filing's fields
 * or sends anything to CBP.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import logger from '../config/logger.js';
import { prisma } from '../config/database.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { isConfigured } from '../services/ai.js';
import { getRequestMeta, writeAuditLog } from '../services/auditLog.js';
import { MAX_FILE_BYTES, MAX_FILES_PER_EXTRACTION } from '../services/docExtraction/ingest.js';
import { DocLimitError, usageFor } from '../services/docExtraction/limits.js';
import {
  deleteExtraction, getExtraction, listExtractions, pageImagePath, recordDecisions, submitExtraction, uploadsDir, type StoredExtraction,
} from '../services/docExtraction/store.js';
import { actorOf } from '../services/history/record.js';
import { seesRollout } from '../services/rollout.js';

const router = Router();
router.use(authMiddleware);

/** Off, or not for this user: the routes do not exist. */
export function docExtractionGate(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user || !seesRollout(env.DOC_EXTRACTION, req.user.isPlatformAdmin)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
}
router.use(docExtractionGate);

// The claimed type only decides whether the upload is accepted at all. What the
// file really is comes from its bytes, when it is read (ingest.ts).
const READABLE = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(uploadsDir(), { recursive: true });
      cb(null, uploadsDir());
    },
    // A random name; only the extension is kept, and only from a fixed list.
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `${crypto.randomBytes(16).toString('hex')}${['.pdf', '.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : ''}`);
    },
  }),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES_PER_EXTRACTION },
  fileFilter: (_req, file, cb) => {
    if (READABLE.has(file.mimetype)) cb(null, true);
    else cb(new UploadRefused('Only PDF, JPEG, PNG and WebP files can be read.'));
  },
});

class UploadRefused extends Error {}

const removeUploads = (files: Express.Multer.File[] | undefined) => {
  for (const f of files ?? []) fs.promises.unlink(f.path).catch(() => undefined);
};

const uuid = z.string().uuid();
const createBody = z.object({ filingType: z.enum(['ISF-10', 'ISF-5']), filingId: uuid.optional() });
const decisionsBody = z.object({
  filingId: uuid.optional(),
  decisions: z.array(z.object({ path: z.string().min(1).max(120), action: z.enum(['accepted', 'edited', 'rejected']) })).max(2000),
});

/** What a list shows: enough to recognise a review, none of what it read. */
function summary(row: StoredExtraction) {
  return {
    id: row.id,
    status: row.status,
    filingType: row.filingType,
    filingId: row.filingId,
    appliedAt: row.appliedAt,
    createdAt: row.createdAt,
    documents: row.documents.map((d) => ({ id: d.id, fileName: d.fileName, pages: d.pages, type: d.detectedType ?? 'not_read' })),
  };
}

/** The stored row as the client sees it. Storage paths and hashes stay on the server. */
function present(row: StoredExtraction) {
  const result = (row.result ?? {}) as { fields?: unknown[]; notices?: unknown; missing?: unknown[]; crossChecks?: unknown[] };
  return {
    ...summary(row),
    failure: row.failure,
    // Per field: accepted, edited or rejected. Never values.
    decisions: row.decisions ?? [],
    fields: result.fields ?? [],
    notices: result.notices ?? {},
    missing: result.missing ?? [],
    crossChecks: result.crossChecks ?? [],
    pipelineVersion: row.pipelineVersion,
  };
}

// ─── POST / ───────────────────────────────────────────────
router.post('/', (req: AuthRequest, res: Response, next: NextFunction) => {
  upload.array('files', MAX_FILES_PER_EXTRACTION)(req, res, (err: unknown) => {
    if (!err) return next();
    removeUploads(req.files as Express.Multer.File[] | undefined);
    if (err instanceof UploadRefused) return res.status(400).json({ error: err.message });
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'A file is over the 10 MB limit.'
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Up to ${MAX_FILES_PER_EXTRACTION} documents can be read at once.`
        : 'The upload could not be read.';
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message });
    }
    return next(err);
  });
}, async (req: AuthRequest, res: Response): Promise<void> => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    const body = createBody.safeParse(req.body);
    if (!body.success || files.length === 0) {
      removeUploads(files);
      res.status(400).json({ error: files.length === 0 ? 'No documents were uploaded.' : 'Choose ISF-10 or ISF-5.' });
      return;
    }
    if (!isConfigured()) {
      removeUploads(files);
      res.status(503).json({ error: 'Reading documents is not available at the moment.' });
      return;
    }
    if (body.data.filingId) {
      const filing = await prisma.filing.findFirst({ where: { id: body.data.filingId, orgId: req.user!.orgId }, select: { id: true } });
      if (!filing) {
        removeUploads(files);
        res.status(404).json({ error: 'Filing not found' });
        return;
      }
    }
    const row = await submitExtraction({
      orgId: req.user!.orgId, userId: req.user!.id, filingType: body.data.filingType, filingId: body.data.filingId,
      files: files.map((f) => ({ originalName: f.originalname, storedName: f.filename, mime: f.mimetype, size: f.size })),
    });
    res.status(202).json({ id: row.id, status: row.status });
    writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id, action: 'extraction.started', entityType: 'document_extraction', entityId: row.id,
      newValue: { filingType: row.filingType, files: row.documents.map((d) => d.fileName) }, ...getRequestMeta(req as any),
    });
  } catch (err) {
    removeUploads(files);
    if (err instanceof DocLimitError) {
      res.status(429).json({ error: err.message, scope: err.scope, resetsAt: err.resetsAt.toISOString() });
      return;
    }
    logger.error({ err: err instanceof Error ? err.message : String(err) }, '[Extractions] start failed');
    res.status(500).json({ error: 'The documents could not be read.' });
  }
});

/** The caller's extraction, or a 404 that does not say whether the id exists elsewhere. */
async function own(req: AuthRequest, res: Response): Promise<StoredExtraction | null> {
  const id = uuid.safeParse(req.params.id);
  const row = id.success ? await getExtraction(id.data, req.user!.orgId) : null;
  if (!row) res.status(404).json({ error: 'Extraction not found' });
  return row;
}

// ─── GET / ────────────────────────────────────────────────
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const filingId = z.object({ filingId: uuid.optional() }).safeParse(req.query);
    if (!filingId.success) {
      res.status(400).json({ error: 'That is not a filing id.' });
      return;
    }
    const rows = await listExtractions({ orgId: req.user!.orgId, userId: req.user!.id }, filingId.data.filingId);
    res.json({ extractions: rows.map(summary) });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, '[Extractions] list failed');
    res.status(500).json({ error: 'The reviews could not be loaded.' });
  }
});

// ─── GET /:id ─────────────────────────────────────────────
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const row = await own(req, res);
    if (!row) return;
    res.json({ ...present(row), usage: await usageFor({ userId: req.user!.id, orgId: req.user!.orgId }) });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, '[Extractions] get failed');
    res.status(500).json({ error: 'The extraction could not be loaded.' });
  }
});

// ─── GET /:id/documents/:docId/pages/:n ───────────────────
router.get('/:id/documents/:docId/pages/:n', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const row = await own(req, res);
    if (!row) return;
    const page = Number(req.params.n);
    const doc = row.documents.find((d) => d.id === req.params.docId);
    if (!doc || !Number.isInteger(page) || page < 1 || page > doc.pages) {
      res.status(404).json({ error: 'Page not found' });
      return;
    }
    const file = pageImagePath(row.id, doc.id, page);
    if (!fs.existsSync(file)) {
      res.status(404).json({ error: 'Page not found' });
      return;
    }
    // A PNG we rendered ourselves, never the uploaded file, so nothing a document carries can run in the browser.
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, '[Extractions] page failed');
    res.status(500).json({ error: 'The page could not be loaded.' });
  }
});

// ─── POST /:id/decisions ──────────────────────────────────
router.post('/:id/decisions', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const id = uuid.safeParse(req.params.id);
    const body = decisionsBody.safeParse(req.body);
    if (!id.success) {
      res.status(404).json({ error: 'Extraction not found' });
      return;
    }
    if (!body.success) {
      res.status(400).json({ error: 'The decisions are not in the expected form.' });
      return;
    }
    const row = await recordDecisions(id.data, actorOf(req), body.data);
    if (!row) {
      res.status(404).json({ error: 'Extraction not found' });
      return;
    }
    res.json(present(row));
    writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id, action: 'extraction.decided', entityType: 'document_extraction', entityId: row.id,
      newValue: {
        filingId: row.filingId,
        accepted: body.data.decisions.filter((d) => d.action === 'accepted').length,
        edited: body.data.decisions.filter((d) => d.action === 'edited').length,
        rejected: body.data.decisions.filter((d) => d.action === 'rejected').length,
      },
      ...getRequestMeta(req as any),
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, '[Extractions] decisions failed');
    res.status(500).json({ error: 'The decisions could not be saved.' });
  }
});

// ─── DELETE /:id ──────────────────────────────────────────
router.delete('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const id = uuid.safeParse(req.params.id);
    const outcome = id.success ? await deleteExtraction(id.data, req.user!.orgId) : 'not_found';
    if (outcome === 'applied') {
      res.status(409).json({ error: 'These documents belong to a filing now. They stay with it.' });
      return;
    }
    if (!id.success || outcome === 'not_found') {
      res.status(404).json({ error: 'Extraction not found' });
      return;
    }
    res.json({ message: 'Extraction deleted' });
    writeAuditLog({
      orgId: req.user!.orgId, userId: req.user!.id, action: 'extraction.deleted', entityType: 'document_extraction', entityId: id.data,
      ...getRequestMeta(req as any),
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, '[Extractions] delete failed');
    res.status(500).json({ error: 'The extraction could not be deleted.' });
  }
});

export default router;
