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
import { abiPgaDeclarationSchema } from '../schemas/abiDocument.js';
import type { AbiDocumentBody } from '../services/abi/types.js';
import type { Answer } from '../services/clients/clients.js';
import { searchSchema, type pgaBook } from '../services/pga/book.js';
import { lookupPgaFlags } from '../services/compliance/pgaFlags.js';
import { products, productSchema } from '../services/pga/fda/products.js';
import { firmsSchema, notSameSchema, pastRefusals, sayNotSame, undoNotSame } from '../services/pga/fda/refusals/past.js';
import { FDA_CHOICES } from '../services/pga/fda/choices.js';
import { checkDraftPga, pgaEnabledFor } from '../services/pga/index.js';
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

/** Longer than any field takes, so it is still called too long, and no check reads a megabyte of it. */
const short = (v: unknown): unknown =>
  typeof v === 'string' ? v.slice(0, 300)
    : Array.isArray(v) ? v.map(short)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.slice(0, 300), short(x)])) : v;
/** Of an entry, only what the agency checks read. */
const text = z.string().max(200).nullish().transform((v) => v ?? undefined);
const part = <T extends z.ZodRawShape>(shape: T) => z.object(shape).nullish().transform((v) => v ?? undefined);
const entryDraft = z.object({
  entryType: text,
  modeOfTransport: text,
  dates: part({ arrivalDate: text }),
  manifest: z.array(z.object({
    carrier: part({ code: text, vesselName: text }),
    ports: part({ portOfUnlading: text }),
    invoices: z.array(z.object({ items: z.array(z.object({ pga: z.array(abiPgaDeclarationSchema.extend({ data: z.record(z.string(), z.unknown()).optional().transform((v) => short(v) as typeof v) })).max(9).nullish() })).max(999).nullish() })).max(999).nullish(),
  })).max(99).nullish(),
});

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
/** What the FDA panel offers. It changes with a release, not during a day. */
router.get('/fda/choices', (_req, res: Response): void => {
  res.set('Cache-Control', 'private, max-age=3600').json({ choices: FDA_CHOICES });
});

/** Which tariff numbers of an entry our table connects with FDA: one call for all of its lines. A hint, not CBP's flag. */
const numbers = z.object({ hts: z.array(z.string().regex(/^\d{10}$/)).max(5000) });
router.post('/fda/hints', (req: AuthRequest, res: Response): void => {
  const input = parse(numbers, req, res);
  if (input) res.json({ hinted: input.hts.filter((hts) => lookupPgaFlags(hts).some((f) => f.agency === 'FDA')) });
});

/** A draft as the wizard holds it, saved or not. Nothing is kept. */
const draft = z.object({ entry: entryDraft });
router.post('/check', (req: AuthRequest, res: Response): void => {
  const input = parse(draft, req, res);
  if (input) res.json({ issues: checkDraftPga(input.entry as AbiDocumentBody) });
});

/** What FDA refused of these firms before. A POST, as searching is; a viewer may ask. */
router.post('/fda/refusals', async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(firmsSchema, req, res);
  if (input) res.json(await pastRefusals(req.user!, input.firms));
});

bookRoutes('/parties', 'party', 'Party', partySchema, parties);
router.post('/parties/:partyId/not-same', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  const input = parse(notSameSchema, req, res);
  if (input) send(res, await sayNotSame(req.user!, String(req.params.partyId), input.feis));
});
router.delete('/parties/:partyId/not-same', canEdit, async (req: AuthRequest, res: Response): Promise<void> => {
  send(res, await undoNotSame(req.user!, String(req.params.partyId)));
});
bookRoutes('/products', 'product', 'Product', productSchema, products);

export default router;
