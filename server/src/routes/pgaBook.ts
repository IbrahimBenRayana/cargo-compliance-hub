/**
 * An organization's party book and product memory for agency (PGA) data
 * (docs/specs/fda-pga.md). Behind FDA_PGA: whoever does not see the rollout
 * gets 404. Searching is a POST, as with clients: addresses end up in access logs.
 */
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { CAPABILITIES } from '../config/plans.js';
import { authMiddleware, requireRole, type AuthRequest } from '../middleware/auth.js';
import { requireCapability } from '../middleware/requireCapability.js';
import type { Answer } from '../services/clients/clients.js';
import { searchSchema, type pgaBook } from '../services/pga/book.js';
import { products, productSchema } from '../services/pga/fda/products.js';
import { pgaEnabledFor } from '../services/pga/index.js';
import { parties, partySchema } from '../services/pga/parties.js';

const router = Router();
router.use(authMiddleware);
router.use((req: AuthRequest, res: Response, next: NextFunction): void => {
  if (pgaEnabledFor(!!req.user?.isPlatformAdmin)) return next();
  res.status(404).json({ error: 'Not found' });
});
router.use(requireCapability(CAPABILITIES.ABI_ENTRY));
const canEdit = requireRole('operator', 'admin', 'owner');
const isAdmin = requireRole('admin', 'owner');

function parse<T extends z.ZodTypeAny>(schema: T, req: AuthRequest, res: Response): z.output<T> | null {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
  res.status(422).json({ error: issues[0].message, code: 'INVALID', issues });
  return null;
}
const send = (res: Response, { httpStatus, body }: Answer) => { res.status(httpStatus).json(body); };

const editor = z.string().uuid().optional();
function bookRoutes<S extends z.ZodTypeAny>(path: string, one: string, what: string, schema: S, book: ReturnType<typeof pgaBook<any, z.output<S>>>) {
  const param = `${one}Id`;
  const id = (req: AuthRequest) => String(req.params[param]);
  router.param(param, (_req, res, next, value) => {
    if (z.string().uuid().safeParse(value).success) return next();
    res.status(404).json({ error: `${what} not found` });
  });

  router.post(`${path}/search`, async (req: AuthRequest, res: Response): Promise<void> => {
    const input = parse(searchSchema, req, res);
    if (input) send(res, await book.search(req.user!, input));
  });
  router.get(`${path}/:${param}`, async (req: AuthRequest, res: Response): Promise<void> => {
    send(res, await book.get(req.user!, id(req)));
  });
  const newOne = z.object({ id: z.string().uuid(), editor, [one]: schema });
  router.post(path, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    const input = parse(newOne, req, res) as ({ id: string; editor?: string } & Record<string, z.output<S>>) | null;
    if (input) send(res, await book.create(req.user!, input, input[one]));
  });
  const change = z.object({ version: z.number().int(), editor, [one]: schema });
  router.put(`${path}/:${param}`, canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
    const input = parse(change, req, res) as ({ version: number; editor?: string } & Record<string, z.output<S>>) | null;
    if (input) send(res, await book.update(req.user!, id(req), input, input[one]));
  });
  router.delete(`${path}/:${param}`, isAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    send(res, await book.remove(req.user!, id(req)));
  });
}
bookRoutes('/parties', 'party', 'Party', partySchema, parties);
bookRoutes('/products', 'product', 'Product', productSchema, products);

export default router;
