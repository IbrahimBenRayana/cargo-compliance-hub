/**
 * A broker's clients. Behind CLIENT_FILES: whoever does not see the rollout
 * gets 404. Searching is a POST because the search can be an importer number,
 * and addresses end up in access logs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Response } from 'express';
import { fileTypeFromFile } from 'file-type';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.js';
import { clientSchema, createClient, getClient, searchClients, searchSchema, setArchived, updateClient, type Answer } from '../services/clients/clients.js';
import { bonds, bondSchema } from '../services/clients/bonds.js';
import { seenOnFilings, suggestMid, suggestSchema, suppliers, supplierSchema } from '../services/clients/suppliers.js';
import { withoutSsn, type clientRecords } from '../services/clients/clientRecords.js';
import { getStops, setStops, stopsSchema } from '../services/clients/readiness.js';
import { addPastImporters, addSchema, pastImporters } from '../services/clients/fromFilings.js';
import { clientChanges, clientDocuments, clientFilings, filingsSchema, pageSchema } from '../services/clients/history.js';
import { checkSchema, importerChecks } from '../services/clients/importerChecks.js';
import { powers, powerSchema, revokePower, revokeSchema } from '../services/clients/powers.js';
import { uploadsDir } from '../services/docExtraction/store.js';
import { seesRollout } from '../services/rollout.js';
import { contentDispositionAttachment } from '../utils/httpHeaders.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction): void => {
  if (seesRollout(env.CLIENT_FILES, !!req.user?.isPlatformAdmin)) return next();
  res.status(404).json({ error: 'Not found' });
});
const canEdit = requireRole('operator', 'admin', 'owner');
const isAdmin = requireRole('admin', 'owner');

router.param('id', (_req, res, next, id) => {
  if (z.string().uuid().safeParse(id).success) return next();
  res.status(404).json({ error: 'Client not found' });
});

/** The first problem in words, and each problem with the field it is about. */
function parse<T extends z.ZodTypeAny>(schema: T, req: AuthRequest, res: Response): z.output<T> | null {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
  res.status(422).json({ error: issues[0].message, code: 'INVALID', issues });
  return null;
}
const send = (res: Response, { httpStatus, body }: Answer) => { res.status(httpStatus).json(body); };

router.post('/search', async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(searchSchema, req, res);
  if (input) send(res, await searchClients(req.user!, input));
});

// Before /:id, which would take the name for a client.
router.get('/from-filings', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await pastImporters(req.user!));
});
router.post('/from-filings', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(addSchema, req, res);
  if (input) send(res, await addPastImporters(req.user!, input));
});

// What stops a send instead of asking. Everyone here may know; an admin decides.
router.get('/send-rules', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await getStops(req.user!));
});
router.put('/send-rules', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(stopsSchema, req, res);
  if (input) send(res, await setStops(req.user!, input.stops));
});

router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await getClient(req.user!, String(req.params.id)));
});

const editor = z.string().uuid().optional();
const createSchema = z.object({ id: z.string().uuid().optional(), editor, client: clientSchema });
router.post('/', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(createSchema, req, res);
  if (input) send(res, await createClient(req.user!, input.client, input));
});

const updateSchema = z.object({ version: z.number().int(), editor, client: clientSchema });
router.put('/:id', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(updateSchema, req, res);
  if (input) send(res, await updateClient(req.user!, String(req.params.id), input, input.client));
});

router.post('/:id/archive', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await setArchived(req.user!, String(req.params.id), true));
});
router.post('/:id/restore', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await setArchived(req.user!, String(req.params.id), false));
});

router.get('/:id/filings', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await clientFilings(req.user!, String(req.params.id), filingsSchema.parse(req.query)));
});
router.get('/:id/documents', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await clientDocuments(req.user!, String(req.params.id), pageSchema.parse(req.query)));
});
router.get('/:id/changes', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await clientChanges(req.user!, String(req.params.id), pageSchema.parse(req.query)));
});

// ─── Records kept on a client ────────────────────────────

const READABLE: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' };
const WRONG_TYPE = 'Only PDF, JPEG and PNG files can be added.';
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(uploadsDir(), { recursive: true }); cb(null, uploadsDir()); },
    // Nothing that was typed reaches a path.
    filename: (_req, file, cb) => cb(null, `${crypto.randomBytes(16).toString('hex')}${READABLE[file.mimetype]}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => (file.mimetype in READABLE ? cb(null, true) : cb(new Error(WRONG_TYPE))),
}).single('file');

/** Everyone reads them; a viewer changes nothing and downloads nothing, and only an admin removes. */
function recordRoutes<S extends z.ZodTypeAny>(name: string, one: string, schema: S, records: Pick<ReturnType<typeof clientRecords<any, z.output<S>, any>>, 'list' | 'create' | 'update' | 'remove' | 'missing' | 'addFile' | 'getFile' | 'removeFile'>, what: string) {
  const all = `/:id/${name}`;
  const param = `${one}Id`;
  const ids = (req: AuthRequest) => [String(req.params.id), String(req.params[param])] as const;
  router.param(param, (_req, res, next, id) => {
    if (z.string().uuid().safeParse(id).success) return next();
    res.status(404).json({ error: `${what} not found` });
  });

  router.get(all, async (req: AuthRequest, res: Response): Promise<void> => {
    send(res, await records.list(req.user!, String(req.params.id)));
  });
  const newOne = z.object({ id: z.string().uuid(), editor, [one]: schema });
  router.post(all, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    const input = parse(newOne, req, res) as { id: string; editor?: string } & Record<string, z.output<S>> | null;
    if (input) send(res, await records.create(req.user!, String(req.params.id), input, input[one]));
  });
  const changeSchema = z.object({ version: z.number().int(), editor, [one]: schema });
  router.put(`${all}/:${param}`, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    const input = parse(changeSchema, req, res) as { version: number; editor?: string } & Record<string, z.output<S>> | null;
    if (input) send(res, await records.update(req.user!, ...ids(req), input, input[one]));
  });
  router.delete(`${all}/:${param}`, isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    send(res, await records.remove(req.user!, ...ids(req)));
  });

  router.post(`${all}/:${param}/files`, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    // Before the file is taken in.
    const missing = await records.missing(req.user!, ...ids(req));
    if (missing) return send(res, missing);
    const refused = await new Promise<{ status: number; error: string } | null>((done) => {
      upload(req, res, (err: unknown) => {
        if (!err) return done(null);
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return done({ status: 413, error: 'This file is over the 10 MB limit.' });
        return done({ status: 400, error: err instanceof Error && err.message === WRONG_TYPE ? WRONG_TYPE : 'The upload could not be read. Try again.' });
      });
    });
    const file = req.file;
    if (refused || !file) { res.status(refused?.status ?? 400).json({ error: refused?.error ?? 'Choose a file.' }); return; }
    let kept = false;
    try {
      // What the file is comes from its content, not from what the browser says.
      const type = (await fileTypeFromFile(file.path))?.mime;
      if (!type || !(type in READABLE)) { res.status(400).json({ error: WRONG_TYPE }); return; }
      // The browser sends the name as UTF-8; multer reads it as Latin-1.
      const fileName = Array.from(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(-255).join('') || 'file';
      const result = await records.addFile(req.user!, ...ids(req), { path: file.path, storedAs: file.filename, name: fileName, type, size: file.size, revocation: req.body?.revocation === 'yes' });
      kept = result.kept;
      send(res, result);
    } finally {
      if (!kept) await fs.promises.unlink(file.path).catch(() => undefined);
    }
  });

  // Not for viewers: importer numbers stand on it in full.
  router.get(`${all}/:${param}/files/:fileId`, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    const doc = await records.getFile(req.user!, ...ids(req), String(req.params.fileId));
    const stored = doc && path.join(uploadsDir(), doc.storagePath);
    if (!doc || !stored || !fs.existsSync(stored)) { res.status(404).json({ error: 'File not found' }); return; }
    // Saved, never opened under our own address.
    res.setHeader('Content-Disposition', contentDispositionAttachment(withoutSsn(doc.fileName)));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(stored).on('error', () => res.destroy()).pipe(res);
  });
  router.delete(`${all}/:${param}/files/:fileId`, isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    send(res, await records.removeFile(req.user!, ...ids(req), String(req.params.fileId)));
  });
}
router.param('fileId', (_req, res, next, id) => {
  if (z.string().uuid().safeParse(id).success) return next();
  res.status(404).json({ error: 'File not found' });
});

recordRoutes('powers', 'power', powerSchema, powers, 'Power of attorney');
router.post('/:id/powers/:powerId/revoke', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(revokeSchema, req, res);
  if (input) send(res, await revokePower(req.user!, String(req.params.id), String(req.params.powerId), input));
});

recordRoutes('checks', 'check', checkSchema, importerChecks, 'Check');
recordRoutes('bonds', 'bond', bondSchema, bonds, 'Bond');
recordRoutes('suppliers', 'supplier', supplierSchema, suppliers, 'Supplier');
router.get('/:id/suppliers-seen', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await seenOnFilings(req.user!, String(req.params.id)));
});
router.post('/suggest-mid', canEdit, (req: AuthRequest, res: Response): void => {
  const party = parse(suggestSchema, req, res);
  if (party) res.json({ suggested: suggestMid(party) });
});

export default router;
