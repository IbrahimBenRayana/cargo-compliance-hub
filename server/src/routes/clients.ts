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
import { addPastImporters, addSchema, pastImporters } from '../services/clients/fromFilings.js';
import { addFile, createPower, getFile, listPowers, powerExists, powerSchema, removeFile, removePower, revokePower, revokeSchema, updatePower } from '../services/clients/powers.js';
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

for (const [name, what] of [['powerId', 'Power of attorney'], ['fileId', 'File']]) {
  router.param(name, (_req, res, next, id) => {
    if (z.string().uuid().safeParse(id).success) return next();
    res.status(404).json({ error: `${what} not found` });
  });
}

// Before /:id, which would take the name for a client.
router.get('/from-filings', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await pastImporters(req.user!));
});
router.post('/from-filings', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(addSchema, req, res);
  if (input) send(res, await addPastImporters(req.user!, input));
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

// ─── Powers of attorney ──────────────────────────────────
const isAdmin = requireRole('admin', 'owner');
const ids = (req: AuthRequest) => [String(req.params.id), String(req.params.powerId)] as const;

router.get('/:id/powers', async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await listPowers(req.user!, String(req.params.id)));
});

const addPowerSchema = z.object({ id: z.string().uuid(), editor, power: powerSchema });
router.post('/:id/powers', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(addPowerSchema, req, res);
  if (input) send(res, await createPower(req.user!, String(req.params.id), input, input.power));
});

const changePowerSchema = z.object({ version: z.number().int(), editor, power: powerSchema });
router.put('/:id/powers/:powerId', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(changePowerSchema, req, res);
  if (input) send(res, await updatePower(req.user!, ...ids(req), input, input.power));
});

router.post('/:id/powers/:powerId/revoke', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(revokeSchema, req, res);
  if (input) send(res, await revokePower(req.user!, ...ids(req), input));
});
router.delete('/:id/powers/:powerId', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await removePower(req.user!, ...ids(req)));
});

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

router.post('/:id/powers/:powerId/files', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  // Before the file is taken in.
  if (!await powerExists(req.user!, ...ids(req))) { res.status(404).json({ error: 'Power of attorney not found' }); return; }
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
    const name = Array.from(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(-255).join('') || 'file';
    const result = await addFile(req.user!, ...ids(req), { path: file.path, storedAs: file.filename, name, type, size: file.size, revocation: req.body?.revocation === 'yes' });
    kept = result.kept;
    send(res, result);
  } finally {
    if (!kept) await fs.promises.unlink(file.path).catch(() => undefined);
  }
});

// Not for viewers: importer numbers stand on it in full.
router.get('/:id/powers/:powerId/files/:fileId', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const doc = await getFile(req.user!, ...ids(req), String(req.params.fileId));
  const stored = doc && path.join(uploadsDir(), doc.storagePath);
  if (!doc || !stored || !fs.existsSync(stored)) { res.status(404).json({ error: 'File not found' }); return; }
  // Saved, never opened under our own address.
  res.setHeader('Content-Disposition', contentDispositionAttachment(doc.fileName));
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(stored).on('error', () => res.destroy()).pipe(res);
});
router.delete('/:id/powers/:powerId/files/:fileId', isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await removeFile(req.user!, ...ids(req), String(req.params.fileId)));
});

export default router;
