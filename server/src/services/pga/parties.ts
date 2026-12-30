/**
 * The firms an organization names on agency data: makers, shippers, FDA
 * importers, FSVP importers. A number is checked for its form only; whether
 * FDA knows it is asked once we hold a key for FDA's FEI service (spec Q9).
 */
import type { PgaParty } from '@prisma/client';
import { z } from 'zod';
import { contains, pgaBook } from './book.js';
import { EMAIL, PHONE } from './fda/check.js';
import { country, optional, optionalCode, required } from './fields.js';
import type { PgaIdentifierType } from './types.js';

/** No EIN: FDA takes none, and we keep no tax number we do not need. */
const IDENTIFIERS: Partial<Record<PgaIdentifierType, { form: RegExp; message: string }>> = {
  DUNS: { form: /^(?!0+$)\d{9}$/, message: 'A DUNS number has 9 digits.' }, // SG Table 9-17
  FEI: { form: /^(?!0+$)\d{1,10}$/, message: 'An FEI has 1 to 10 digits.' }, // SG Table 9-17
  FFR: { form: /^(?!0+$)\d{11}$/, message: 'A food facility registration number has 11 digits.' },
  // Sent as an affirmation, which holds 30 characters (SG Table 6-16).
  DEVICE_REG: { form: /^[A-Z0-9]{1,30}$/, message: 'A device registration number is up to 30 letters and digits.' },
  DRUG_REG: { form: /^[A-Z0-9]{1,30}$/, message: 'A drug registration number is up to 30 letters and digits.' },
};
const plain = (v: string) => v.replace(/[\s-]/g, '').toUpperCase();

const identifiers = z.array(z.object({ type: z.string(), value: z.string().max(60).transform(plain) })).max(20).default([])
  .transform((list) => list.filter((i) => i.value !== ''))
  .superRefine((list, ctx) => list.forEach(({ type, value }, i) => {
    const rule = IDENTIFIERS[type as PgaIdentifierType];
    if (!rule) ctx.addIssue({ code: 'custom', path: [i, 'type'], message: 'Choose a number FDA uses: DUNS, FEI, or a food, device or drug registration.' });
    else if (!rule.form.test(value)) ctx.addIssue({ code: 'custom', path: [i, 'value'], message: rule.message });
    else if (list.findIndex((other) => other.type === type) < i) ctx.addIssue({ code: 'custom', path: [i, 'type'], message: 'A firm has one number of each kind.' });
  }))
  .transform((list) => list.map(({ type, value }) => ({ type, value })));

const US_STATES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR GU VI AS MP'.split(' '));
const PROVINCES = new Set('AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '));

export const partySchema = z.object({
  name: required(32, 100, "Enter the firm's name."),
  address1: optional(23, 90),
  address2: optional(32, 100),
  aptSuite: optional(5, 5),
  city: optional(21, 80),
  stateProvince: optionalCode(/^[A-Z0-9]{1,3}$/, 'Use a code of up to 3 letters or digits, or leave this empty.'),
  country,
  zip: z.preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() || null : v ?? null), z.string().max(20).nullable()),
  identifiers,
  contact: z.object({
    name: optional(23, 90),
    phone: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v ?? null), z.string().regex(PHONE, 'Use 7 to 15 characters, such as (713)555-8765 or (+65)9052-3529.').nullable()),
    email: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v ?? null), z.string().max(100).regex(EMAIL, 'Enter one email address.').nullable()),
  }).nullish().transform((c) => ({ name: c?.name ?? null, phone: c?.phone ?? null, email: c?.email ?? null })),
}).transform((p) => ({ ...p, zip: p.country === 'US' ? p.zip?.replace(/[\s-]/g, '') ?? null : p.zip }))
  .superRefine((p, ctx) => {
    const wrong = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (p.stateProvince && p.country === 'US' && !US_STATES.has(p.stateProvince)) wrong('stateProvince', "Use the state's two letters, such as TX.");
    if (p.stateProvince && p.country === 'CA' && !PROVINCES.has(p.stateProvince)) wrong('stateProvince', "Use the province's two letters, such as ON.");
    if (p.zip && p.country === 'US' && !/^(\d{5}|\d{9})$/.test(p.zip)) wrong('zip', 'A ZIP code has 5 or 9 digits.');
    else if (p.zip && !/^[A-Z0-9 -]{1,9}$/.test(p.zip)) wrong('zip', 'A postal code is up to 9 letters and digits.');
  });
export type PartyInput = z.output<typeof partySchema>;

/** As it was typed: the names a line uses for a party (`PgaPartyData`), and its contact. */
export function typedParty(p: PgaParty): PartyInput {
  const { name, address1, address2, aptSuite, city, stateProvince, country: from, zip } = p;
  const numbers = (p.identifiers as PartyInput['identifiers']).map(({ type, value }) => ({ type, value }));
  return { name, address1, address2, aptSuite, city, stateProvince, country: from, zip, identifiers: numbers, contact: { name: p.contactName, phone: p.contactPhone, email: p.contactEmail } };
}
export const partyView = (p: PgaParty) => ({ id: p.id, version: p.version, ...typedParty(p), updatedAt: p.updatedAt });

export const parties = pgaBook<PgaParty, PartyInput>({
  entity: 'pga_party', one: 'party', many: 'parties', what: 'Party',
  rows: (db) => db.pgaParty as never,
  order: [{ name: 'asc' }, { id: 'asc' }],
  matches: ({ search }) => (search ? { OR: [{ name: contains(search) }, { city: contains(search) }, { identifiers: { array_contains: [{ value: plain(search) }] } }] } : {}),
  typed: typedParty,
  stored: ({ contact, ...fields }) => ({ ...fields, contactName: contact.name, contactPhone: contact.phone, contactEmail: contact.email }),
  view: partyView,
  /** Another firm with the same number is most likely the same firm, added twice. Said, not refused. */
  async beside(db, orgId, p) {
    const numbers = typedParty(p).identifiers;
    if (numbers.length === 0) return { sameNumber: [] };
    const sameNumber = await db.pgaParty.findMany({
      where: { orgId, deletedAt: null, id: { not: p.id }, OR: numbers.map((n) => ({ identifiers: { array_contains: [n] } })) },
      select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 5,
    });
    return { sameNumber };
  },
});
