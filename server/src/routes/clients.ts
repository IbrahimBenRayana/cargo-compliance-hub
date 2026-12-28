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
import { addPastImporters, addSchema, pastImporters } from '../services/clients/fromFilings.js';
import { seesRollout } from '../services/rollout.js';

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

export default router;
