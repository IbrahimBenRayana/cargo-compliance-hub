/**
 * What an organization told FDA about a product before, to fill the next
 * shipment from after a person confirms it. Checked by the same tables as a
 * line (check.ts), but a line asks for more: what changes from one shipment
 * to the next is never kept here.
 */
import type { PgaParty, PgaProductParty, PgaProductProfile } from '@prisma/client';
import { z } from 'zod';
import { allowedIndustryCodes, FDA_AOC_CODES, FDA_SCENARIOS, parseFdaProductCode } from '../../../data/fda/index.js';
import { contains, pgaBook } from '../book.js';
import { optional, optionalCode, optionalCountry, required } from '../fields.js';
import { partyView } from '../parties.js';
import { PN_CONVEYANCE_AOCS } from './check.js';

const AFFIRMATIONS = new Map(FDA_AOC_CODES.map((a) => [a.code, a]));
const code = (max: number) => z.string().max(max).transform((v) => v.trim().toUpperCase());

export const productSchema = z.object({
  description: required(255, 255, 'Say what the product is.'),
  sku: optional(100, 100),
  htsNumber: z.preprocess((v) => (typeof v === 'string' ? v.replace(/[\s.]/g, '') || null : v ?? null), z.string().regex(/^\d{6,10}$/, 'A tariff number has 6 to 10 digits.').nullable()),
  program: code(3),
  processing: optionalCode(/^[A-Z0-9]{1,3}$/, 'Choose the processing code.'),
  productCode: z.string().max(20).transform((v) => v.replace(/\s/g, '').toUpperCase()),
  intendedUseCode: optionalCode(/^[A-Z0-9.]{1,16}$/, 'Choose the intended use.'),
  tradeName: optional(35, 100),
  commonName: optional(57, 57),
  countryOfProduction: optionalCountry,
  affirmations: z.array(z.object({ code: code(5), value: optional(30, 30), role: code(3).nullish() })).max(30).default([])
    .transform((list) => list.map((a) => ({ code: a.code, ...(a.value && { value: a.value }), ...(a.role && { role: a.role }) }))),
  parties: z.array(z.object({ role: code(3), partyId: z.string().uuid('Choose the firm.') })).max(20).default([]),
}).superRefine((p, ctx) => {
  const wrong = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  // Food has two chapters, with and without Prior Notice in the entry: which one is up to the shipment.
  const scenarios = FDA_SCENARIOS.filter((s) => s.program === p.program);
  if (scenarios.length === 0) return wrong(['program'], 'Choose food, cosmetics, devices or radiation-emitting products.');
  const processing = new Set(scenarios.flatMap((s) => s.processingCodes.map((c) => c.code)));
  if (processing.size > 0 ? !processing.has(p.processing ?? '') : p.processing !== null) {
    return wrong(['processing'], processing.size > 0 ? `Choose the processing code: ${[...processing].join(', ')}.` : 'This program takes no processing code.');
  }

  const parts = parseFdaProductCode(p.productCode);
  if (!parts) wrong(['productCode'], 'An FDA product code has 7 characters, such as 16AEE45.');
  else if (!allowedIndustryCodes(p.program, p.processing ?? undefined)?.includes(parts.industry)) wrong(['productCode'], `Industry ${parts.industry} does not belong to this FDA program.`);

  const uses = scenarios.flatMap((s) => s.intendedUse).filter((r) => r.processing.length === 0 || r.processing.includes(p.processing ?? '')).flatMap((r) => r.codes.map((c) => c.code));
  if (p.intendedUseCode && !uses.includes(p.intendedUseCode)) wrong(['intendedUseCode'], uses.length > 0 ? 'FDA does not take this intended use for this program.' : 'FDA takes no intended use for this program.');

  const roles = new Set(scenarios.flatMap(({ entityRoles: r }) => [...r.mandatory, ...r.exactlyOneOf.flat(), ...r.conditional, ...r.optional].map((x) => x.code)));
  p.parties.forEach(({ role }, i) => {
    if (!roles.has(role)) wrong(['parties', i, 'role'], 'FDA does not take this role for this program.');
    else if (p.parties.findIndex((other) => other.role === role) < i) wrong(['parties', i, 'role'], 'Each role has one firm.');
  });
  p.affirmations.forEach((a, i) => {
    const known = AFFIRMATIONS.get(a.code);
    if (!known) wrong(['affirmations', i, 'code'], `${a.code || 'This'} is not on FDA's list of affirmations.`);
    else if (PN_CONVEYANCE_AOCS.has(a.code)) wrong(['affirmations', i, 'code'], `${a.code} changes with every shipment, so it is not kept with the product.`);
    else if (known.qualifierRequired && !a.value) wrong(['affirmations', i, 'value'], `${a.code} needs its value.`);
    else if (a.role && !p.parties.some((x) => x.role === a.role)) wrong(['affirmations', i, 'role'], `No firm has the role ${a.role} on this product.`);
  });
}).transform((p) => ({ agency: 'FDA', ...p, parties: [...p.parties].sort((a, b) => a.role.localeCompare(b.role)) }));
export type ProductInput = z.output<typeof productSchema>;

type Row = PgaProductProfile & { parties: (PgaProductParty & { party: PgaParty })[] };

function typedProduct(r: Row): ProductInput {
  const { agency, description, sku, htsNumber, program, processing, productCode, intendedUseCode, tradeName, commonName, countryOfProduction } = r;
  const affirmations = (r.affirmations as ProductInput['affirmations']).map((a) => ({ code: a.code, ...(a.value && { value: a.value }), ...(a.role && { role: a.role }) }));
  return { agency, description, sku, htsNumber, program, processing, productCode, intendedUseCode, tradeName, commonName, countryOfProduction, affirmations, parties: r.parties.map(({ role, partyId }) => ({ role, partyId })) };
}

export const products = pgaBook<Row, ProductInput>({
  entity: 'pga_product', one: 'product', many: 'products', what: 'Product',
  rows: (db) => db.pgaProductProfile as never,
  include: { parties: { include: { party: true }, orderBy: { role: 'asc' } } },
  order: [{ updatedAt: 'desc' }, { id: 'asc' }],
  matches: ({ search, htsNumber }) => ({
    ...(htsNumber && { htsNumber: { startsWith: htsNumber } }),
    ...(search && { OR: [{ description: contains(search) }, { sku: contains(search) }, { productCode: { startsWith: search.replace(/\s/g, '').toUpperCase().replace(/[\\%_]/g, '\\$&') } }] }),
  }),
  typed: typedProduct,
  stored: ({ parties, ...fields }, replacing) => ({ ...fields, parties: { ...(replacing && { deleteMany: {} }), create: parties } }),
  view: (r) => ({
    id: r.id, version: r.version, ...typedProduct(r), updatedAt: r.updatedAt,
    parties: r.parties.map(({ role, partyId, party }) => ({ role, partyId, removed: party.deletedAt !== null, party: partyView(party) })),
  }),
  async refuse(db, orgId, { parties }) {
    const ours = new Set((await db.pgaParty.findMany({ where: { orgId, deletedAt: null, id: { in: parties.map((p) => p.partyId) } }, select: { id: true } })).map((p) => p.id));
    const issues = parties.flatMap((p, i) => (ours.has(p.partyId) ? [] : [{ field: `product.parties.${i}.partyId`, message: `The firm for the role ${p.role} is not in your list. Choose another.` }]));
    return issues.length > 0 ? { httpStatus: 422, body: { error: issues[0].message, code: 'INVALID', issues } } : null;
  },
});
