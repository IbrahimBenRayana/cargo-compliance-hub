/**
 * A broker's clients. Behind CLIENT_FILES: whoever does not see the rollout
 * gets 404. Searching is a POST because the search can be an importer number,
 * and addresses end up in access logs.
 */
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.js';
import { clientSchema, createClient, getClient, searchClients, searchSchema, setArchived, updateClient, type Answer } from '../services/clients/clients.js';
import { bonds, bondSchema } from '../services/clients/bonds.js';
import { seenOnFilings, suggestMid, suggestSchema, suppliers, supplierSchema } from '../services/clients/suppliers.js';
import type { clientRecords } from '../services/clients/clientRecords.js';
import { getStops, setStops, stopsSchema } from '../services/clients/readiness.js';
import { addPastImporters, addSchema, pastImporters } from '../services/clients/fromFilings.js';
import { clientChanges, clientDocuments, clientFilings, filingsSchema, pageSchema } from '../services/clients/history.js';
import { checkSchema, importerChecks } from '../services/clients/importerChecks.js';
import { powers, powerSchema, revokePower, revokeSchema } from '../services/clients/powers.js';
import { seesRollout } from '../services/rollout.js';
import { sendFile, takeFile } from './recordFiles.js';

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
    send(res, await takeFile(req, res, () => records.missing(req.user!, ...ids(req)), (file) => records.addFile(req.user!, ...ids(req), { ...file, revocation: req.body?.revocation === 'yes' })));
  });

  // Not for viewers: importer numbers stand on it in full.
  router.get(`${all}/:${param}/files/:fileId`, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    sendFile(res, await records.getFile(req.user!, ...ids(req), String(req.params.fileId)));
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
