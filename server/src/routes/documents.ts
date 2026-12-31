/**
 * Documents of a filing. `/records/:kind/:id/documents` for every kind;
 * `/documents/:id` is the older address of those on an ISF.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Response } from 'express';
import { fileTypeFromFile } from 'file-type';
import multer from 'multer';
import { z } from 'zod';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { withoutSsn } from '../services/clients/clientRecords.js';
import type { Answer } from '../services/clients/clients.js';
import type { FilingKind } from '../services/deleteDraft.js';
import { uploadsDir } from '../services/docExtraction/store.js';
import { addDocuments, listDocuments, reasonSchema, removeDocument, replaceDocument, takeDocument, type StoredFile } from '../services/documents/filingDocuments.js';
import { actorOf } from '../services/history/record.js';
import { FILING_KINDS } from '../services/history/read.js';
import { contentDispositionAttachment } from '../utils/httpHeaders.js';

const WORD = 'application/msword';
const EXCEL = 'application/vnd.ms-excel';
/** What can be added, and how it ends on the disk. */
const TYPES: Record<string, string> = {
  'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', [WORD]: '.doc', [EXCEL]: '.xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx', 'text/csv': '.csv', 'text/plain': '.txt',
};
const WRONG_TYPE = 'Only PDF, JPEG, PNG, WebP, Word, Excel, CSV and text files can be added.';
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(uploadsDir(), { recursive: true }); cb(null, uploadsDir()); },
    // Nothing that was typed reaches a path.
    filename: (_req, file, cb) => cb(null, `${crypto.randomBytes(16).toString('hex')}${TYPES[file.mimetype]}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => (file.mimetype in TYPES ? cb(null, true) : cb(new Error(WRONG_TYPE))),
}).array('files', 5);

/** What a file is, from its content and not from what the browser says. Null for what is not taken. */
async function typeOf(file: Express.Multer.File): Promise<string | null> {
  const found = (await fileTypeFromFile(file.path))?.mime;
  // Older Word and Excel files look the same from outside.
  if (found === 'application/x-cfb') return file.mimetype === WORD || file.mimetype === EXCEL ? file.mimetype : null;
  if (found) return found in TYPES ? found : null;
  // Text has no mark of its own. Windows calls a CSV file an Excel one.
  const text = /\.csv$/i.test(file.originalname) ? 'text/csv' : file.mimetype;
  if (text !== 'text/csv' && text !== 'text/plain') return null;
  return (await fs.promises.readFile(file.path)).includes(0) ? null : text;
}

const send = (res: Response, { httpStatus, body }: Answer) => { res.status(httpStatus).json(body); };
const of = (req: AuthRequest) => [String(req.params.kind ?? 'filing') as FilingKind, String(req.params.id)] as const;

function routesAt(router: Router, all: string, one: string, download: string) {
  router.get(all, async (req: AuthRequest, res: Response): Promise<void> => { send(res, await listDocuments(req.user!.orgId, ...of(req))); });

  router.post(all, async (req: AuthRequest, res: Response): Promise<void> => {
    // Before the files are taken in.
    const there = await listDocuments(req.user!.orgId, ...of(req));
    if (there.httpStatus !== 200) return send(res, there);
    const refused = await new Promise<{ status: number; error: string } | null>((done) => {
      upload(req, res, (err: unknown) => {
        if (!err) return done(null);
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return done({ status: 413, error: 'A file is over the 10 MB limit.' });
        if (err instanceof multer.MulterError && err.code === 'LIMIT_UNEXPECTED_FILE') return done({ status: 400, error: 'Add up to 5 files at once.' });
        return done({ status: 400, error: err instanceof Error && err.message === WRONG_TYPE ? WRONG_TYPE : 'The upload could not be read. Try again.' });
      });
    });
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    let kept: string[] = [];
    try {
      if (refused || files.length === 0) { res.status(refused?.status ?? 400).json({ error: refused?.error ?? 'Choose a file.' }); return; }
      const checked: StoredFile[] = [];
      for (const file of files) {
        const type = await typeOf(file);
        if (!type) { res.status(400).json({ error: WRONG_TYPE }); return; }
        // The browser sends the name as UTF-8; multer reads it as Latin-1.
        const name = Array.from(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(-255).join('') || 'file';
        checked.push({ path: file.path, storedAs: file.filename, name, type, size: file.size });
      }
      const result = await addDocuments(actorOf(req), ...of(req), checked, String(req.body?.documentType ?? 'other').split(',').map((t) => t.trim()));
      kept = result.kept;
      send(res, result);
    } finally {
      await Promise.all(files.filter((f) => !kept.includes(f.filename)).map((f) => fs.promises.unlink(f.path).catch(() => undefined)));
    }
  });

  router.get(download, async (req: AuthRequest, res: Response): Promise<void> => {
    const doc = await takeDocument(actorOf(req), ...of(req), String(req.params.documentId));
    const stored = doc && path.join(uploadsDir(), doc.storagePath);
    if (!doc || !stored || !fs.existsSync(stored)) { res.status(404).json({ error: doc ? 'The file is missing. Our team has to look at it.' : 'Document not found' }); return; }
    // Saved, never opened under our own address.
    res.setHeader('Content-Disposition', contentDispositionAttachment(withoutSsn(doc.fileName)));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(stored).on('error', () => res.destroy()).pipe(res);
  });

  router.delete(one, async (req: AuthRequest, res: Response): Promise<void> => {
    send(res, await removeDocument(actorOf(req), ...of(req), String(req.params.documentId)));
  });

  router.post(`${one}/replaced`, async (req: AuthRequest, res: Response): Promise<void> => {
    const input = reasonSchema.safeParse(req.body ?? {});
    if (!input.success) { res.status(422).json({ error: input.error.issues[0].message, code: 'INVALID' }); return; }
    send(res, await replaceDocument(actorOf(req), ...of(req), String(req.params.documentId), input.data.reason));
  });
}

function documentsRouter() {
  const router = Router();
  router.use(authMiddleware);
  for (const name of ['id', 'documentId']) {
    router.param(name, (_req, res, next, id) => {
      if (z.string().uuid().safeParse(id).success) return next();
      res.status(404).json({ error: name === 'id' ? 'Filing not found' : 'Document not found' });
    });
  }
  router.param('kind', (_req, res: Response, next: NextFunction, kind) => {
    if ((FILING_KINDS as readonly string[]).includes(kind)) return next();
    res.status(404).json({ error: 'Not found' });
  });
  return router;
}

export const recordDocuments = documentsRouter();
routesAt(recordDocuments, '/:kind/:id/documents', '/:kind/:id/documents/:documentId', '/:kind/:id/documents/:documentId/file');

const router = documentsRouter();
routesAt(router, '/:id', '/:id/:documentId', '/:id/:documentId/download');
export default router;
