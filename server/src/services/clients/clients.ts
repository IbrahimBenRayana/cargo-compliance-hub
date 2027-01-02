/**
 * A broker's clients: who they are, their importer numbers and contacts.
 * An importer number belongs to one client of the organization. Lists and
 * audit text never carry a Social Security number, and a viewer sees only the
 * last four digits of any number.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import { prisma } from '../../config/database.js';
import { isStale, STALE } from '../editRecord.js';
import { clientOwner, currentPun, isMasked, maskedPun, NO_PUN, PUN_PATTERN, sealPun } from '../cbp/payer.js';

export interface Actor { id: string; orgId: string; role: string }
export interface Answer { httpStatus: number; body: unknown }

/** The one way a client's number is written: an ISF fills an empty suffix with 00, so 12-345678900 is 12-3456789. */
export function importerNumberOf(raw: string) {
  const known = canonicalImporterNumber(raw);
  return known && { ...known, number: known.number.replace(/^(\d{2}-\d{7})00$/, '$1') };
}

const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

/** Not said, or people, who can have an EIN and a Social Security number, which have the same nine digits. */
const A_PERSON = ['INDIVIDUAL', 'SOLE_PROPRIETOR'];

export const clientSchema = z.object({
  name: z.string().trim().min(1, 'Enter the client\'s name.').max(255),
  legalForm: z.enum(['CORPORATION', 'LLC', 'PARTNERSHIP', 'SOLE_PROPRIETOR', 'INDIVIDUAL', 'OTHER']).nullish().transform((v) => v ?? null),
  notes: text(4000),
  address1: text(255),
  address2: text(255),
  city: text(100),
  state: text(50),
  postalCode: text(20),
  country: z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, 'Use the two-letter country code.').nullish().transform((v) => v || null),
  nonResident: z.boolean().default(false),
  residentAgent: text(500),
  paymentType: z.enum(['1', '2', '3', '5', '6', '7', '8']).nullish().transform((v) => v ?? null),
  // Left out, or sent back as the ••••12 it was shown as: kept. Empty: cleared.
  payerUnitNumber: z.string().trim().nullish()
    .refine((v) => !v || isMasked(v) || PUN_PATTERN.test(v), 'A payer unit number has 6 digits.')
    .transform((v) => (v === undefined || isMasked(v) ? undefined : v || null)),
  // Statement payment details (docs/specs/cbp-ach.md): left out, kept as they are.
  achMethod: z.enum(['DEBIT', 'CREDIT', 'NONE']).nullable().optional(),
  pmsEnrolled: z.boolean().nullable().optional(),
  statementBranch: z.string().trim().toUpperCase().regex(/^([A-Z0-9]{2})?$/, 'A statement branch has 2 letters or digits.').nullable().optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  achRefundSetUp: z.boolean().nullable().optional(),
  brokerPaysStatements: z.boolean().optional(),
  form5106OnFile: z.boolean().nullish().transform((v) => v ?? null),
  form5106Date: z.string().date('Enter a date.').nullish().transform((v) => (v ? new Date(v) : null)),
  numbers: z.array(z.object({
    /** The row it was read from: correcting a number keeps the row. */
    id: z.string().uuid().nullish(),
    number: z.string().max(20).transform((raw, ctx) => {
      const known = importerNumberOf(raw);
      if (known) return { ...known, noDashes: /^\s*\d{9}\s*$/.test(raw) };
      ctx.addIssue({ code: 'custom', message: 'This is not an importer number. Use 12-3456789, 12-3456789AB, 123-45-6789 or 123456-12345.' });
      return z.NEVER;
    }),
    nameOnFile: text(255),
    isMain: z.boolean().default(false),
  })).max(50).default([]).superRefine((list, ctx) => {
    list.forEach(({ number }, i) => {
      if (list.findIndex((other) => other.number.number === number.number) < i) ctx.addIssue({ code: 'custom', path: [i, 'number'], message: 'This number is on the list twice.' });
    });
  }),
  contacts: z.array(z.object({
    name: z.string().trim().min(1, 'Enter the contact\'s name.').max(255),
    role: text(100),
    email: z.union([z.literal(''), z.string().trim().email('This is not an email address.').max(255)]).nullish().transform((v) => v || null),
    phone: text(40),
  })).max(50).default([]),
}).superRefine(({ legalForm, numbers }, ctx) => {
  if (legalForm && !A_PERSON.includes(legalForm)) return;
  numbers.forEach(({ number }, i) => {
    if (number.noDashes) ctx.addIssue({ code: 'custom', path: ['numbers', i, 'number'], message: 'Type the dashes: 12-3456789 for an EIN, 123-45-6789 for a Social Security number.' });
  });
});
export type ClientInput = z.output<typeof clientSchema>;

/** Everything but the last four: 12-3456789 is ••-•••6789. */
export const maskNumber = (number: string) => number.slice(0, -4).replace(/[A-Z0-9]/g, '•') + number.slice(-4);

const WITH = { numbers: { orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }, { number: 'asc' }] }, contacts: { orderBy: { position: 'asc' } } } satisfies Prisma.ClientInclude;
type Full = Prisma.ClientGetPayload<{ include: typeof WITH }>;

const shownTo = (actor: Actor, number: string) => (actor.role === 'viewer' ? maskNumber(number) : number);

function view(client: Full, actor: Actor) {
  const { orgId: _org, createdById: _by, numbers, contacts, form5106Date, lastEditor: _editor, legacyPayerUnitNumber: _clear, payerUnitNumberEnc: _sealed, payerUnitNumberLast2, ...rest } = client;
  return {
    ...rest,
    payerUnitNumber: maskedPun(payerUnitNumberLast2),
    form5106Date: form5106Date?.toISOString().slice(0, 10) ?? null,
    numbers: numbers.map((n) => ({ id: n.id, number: shownTo(actor, n.number), numberType: n.numberType, nameOnFile: n.nameOnFile, isMain: n.isMain })),
    contacts: contacts.map(({ id, name, role, email, phone }) => ({ id, name, role, email, phone })),
  };
}

/** The same importer, however the number is written. */
export const sameImporter = (a?: string | null, b?: string | null) => (a ?? '') === (b ?? '') || (!!a && !!b && !!importerNumberOf(a) && importerNumberOf(a)!.number === importerNumberOf(b)?.number);

const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Client not found' } };

/** Why this client cannot be chosen for a filing, or null. An archived one can stay on: the send asks about it. */
export async function notOurs(db: Prisma.TransactionClient, orgId: string, clientId?: string | null) {
  if (!clientId || await db.client.findFirst({ where: { id: clientId, orgId }, select: { id: true } })) return null;
  return { status: 422, body: { error: 'Not saved. This client is not in your clients. Choose another.', code: 'CLIENT_NOT_FOUND' } };
}

export async function getClient(actor: Actor, id: string): Promise<Answer> {
  const client = await prisma.client.findFirst({ where: { id, orgId: actor.orgId }, include: WITH });
  return client ? { httpStatus: 200, body: { client: view(client, actor) } } : NOT_FOUND;
}

export const searchSchema = z.object({
  search: z.string().trim().max(255).default(''),
  status: z.enum(['active', 'archived']).default('active'),
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
});

/** What was typed, as the start of an EIN or a CBP-assigned number, or as a whole number of any kind. */
function byNumber(search: string, actor: Actor): Prisma.ClientImporterNumberWhereInput[] {
  const typed = search.toUpperCase();
  if (!/^[\d][\dA-Z\s-]*$/.test(typed)) return [];
  // Finding more than the digits a viewer sees would tell them the others.
  if (actor.role === 'viewer') {
    const last = typed.replace(/[\s-]/g, '').slice(-4);
    return last.length === 4 ? [{ number: { endsWith: last } }] : [];
  }
  // Written as a Social Security number, it is nothing else.
  if (importerNumberOf(typed)?.type === '34') return [{ number: importerNumberOf(typed)!.number }];
  const digits = typed.replace(/[\s-]/g, '');
  const whole = [importerNumberOf(typed)?.number, /^\d{9}$/.test(typed) ? `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}` : undefined];
  return [
    ...whole.flatMap((number) => (number ? [{ number }] : [])),
    ...(digits.length >= 3 ? [
      { numberType: 'EI', number: { startsWith: `${digits.slice(0, 2)}-${digits.slice(2)}` } },
      { numberType: 'ANI', number: { startsWith: digits.length > 6 ? `${digits.slice(0, 6)}-${digits.slice(6)}` : digits } },
    ] : []),
  ];
}

export async function searchClients(actor: Actor, input: z.output<typeof searchSchema>): Promise<Answer> {
  const { search, status, page, pageSize } = input;
  const numbers = byNumber(search, actor);
  const found: Prisma.ClientWhereInput = {
    orgId: actor.orgId,
    ...(search && {
      OR: [
        // The database reads % and _ as "anything".
        { name: { contains: search.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } },
        ...(numbers.length > 0 ? [{ numbers: { some: { OR: numbers } } }] : []),
      ],
    }),
  };
  const active = { ...found, archivedAt: null };
  const archived = { ...found, archivedAt: { not: null } };
  const [rows, activeCount, archivedCount] = await Promise.all([
    prisma.client.findMany({
      where: status === 'active' ? active : archived, include: WITH,
      orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize,
    }),
    prisma.client.count({ where: active }),
    prisma.client.count({ where: archived }),
  ]);
  const total = status === 'active' ? activeCount : archivedCount;
  return {
    httpStatus: 200,
    body: {
      data: rows.map((c) => ({
        id: c.id, name: c.name, legalForm: c.legalForm, archivedAt: c.archivedAt, city: c.city, state: c.state, country: c.country,
        number: c.numbers[0] ? (c.numbers[0].numberType === '34' ? maskNumber(c.numbers[0].number) : shownTo(actor, c.numbers[0].number)) : null,
        numberCount: c.numbers.length,
        contact: c.contacts[0] ? { name: c.contacts[0].name, email: c.contacts[0].email, phone: c.contacts[0].phone } : null,
      })),
      counts: { active: activeCount, archived: archivedCount },
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    },
  };
}

/** One change of importer numbers at a time in an organization. */
export const lockNumbers = (tx: Prisma.TransactionClient, orgId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`client-numbers:${orgId}`}, 0))`;
/** Long enough to wait for a colleague who adds many at once (fromFilings.ts). */
export const PATIENT = { timeout: 30_000 };

/**
 * Another client has one of these numbers: say which, so the broker opens that
 * one instead. Asked before anything is written, one save of numbers at a time
 * in an organization: a number the database itself refuses would stand in full
 * in its log. Whoever writes numbers asks here first.
 */
async function takenBy(tx: Prisma.TransactionClient, orgId: string, input: ClientInput, id?: string): Promise<Answer | null> {
  if (input.numbers.length === 0) return null;
  await lockNumbers(tx, orgId);
  const taken = await tx.clientImporterNumber.findFirst({
    where: { orgId, number: { in: input.numbers.map((n) => n.number.number) }, ...(id && { clientId: { not: id } }) },
    include: { client: { select: { id: true, name: true, archivedAt: true } } },
  });
  if (!taken) return null;
  const { client } = taken;
  return {
    httpStatus: 409,
    body: {
      error: `${client.name} already has the importer number ${maskNumber(taken.number)}${client.archivedAt ? '. It is in your archived clients' : ''}.`,
      code: 'NUMBER_TAKEN', client: { id: client.id, name: client.name, archived: !!client.archivedAt },
      index: input.numbers.findIndex((n) => n.number.number === taken.number),
    },
  };
}

/** Exactly one main number, when there are any. */
function numberRows(input: ClientInput) {
  const main = Math.max(0, input.numbers.findIndex((n) => n.isMain));
  return input.numbers.map((n, i) => ({ number: n.number.number, numberType: n.number.type as string, nameOnFile: n.nameOnFile, isMain: i === main }));
}

function audit(tx: Prisma.TransactionClient, actor: Actor, id: string, action: string, name: string, more: object = {}) {
  return tx.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, via: 'APP', action: `client.${action}`, entityType: 'client', entityId: id, newValue: { name, ...more } } });
}
/** Which numbers came and went, by their last four digits. */
const cameAndWent = (before: string[], next: string[]) => {
  const [added, removed] = [next.filter((n) => !before.includes(n)), before.filter((n) => !next.includes(n))].map((list) => list.map(maskNumber));
  return { ...(added.length > 0 && { numbersAdded: added }), ...(removed.length > 0 && { numbersRemoved: removed }) };
};

/** The PUN lets CBP debit the payer's account: only an owner or admin sets, changes or clears it. */
const MAY_SET_PUN = ['owner', 'admin'];
const PUN_MESSAGE = 'Only an owner or admin can set, change or clear the payer unit number.';
const PUN_NOT_ALLOWED: Answer = { httpStatus: 403, body: { error: PUN_MESSAGE, code: 'PUN_NOT_ALLOWED', issues: [{ field: 'client.payerUnitNumber', message: PUN_MESSAGE }] } };

/** Which screen saves: when its answer got lost, it can save again (editRecord.ts). */
export interface Saving { id?: string; version?: number; editor?: string }

/** `more` goes into the audit entry. */
export async function insertClient(tx: Prisma.TransactionClient, actor: Actor, input: ClientInput, by: Saving, more: object = {}): Promise<Answer> {
  const { numbers: _numbers, contacts, payerUnitNumber, ...fields } = input;
  if (payerUnitNumber && !MAY_SET_PUN.includes(actor.role)) return PUN_NOT_ALLOWED;
  const taken = await takenBy(tx, actor.orgId, input);
  if (taken) return taken;
  const id = by.id ?? randomUUID();
  const client = await tx.client.create({
    data: {
      ...fields, ...(payerUnitNumber && sealPun(clientOwner(id), payerUnitNumber)), id, lastEditor: by.editor ?? null, orgId: actor.orgId, createdById: actor.id,
      numbers: { create: numberRows(input) },
      contacts: { create: contacts.map((c, position) => ({ ...c, position })) },
    },
    include: WITH,
  });
  await audit(tx, actor, client.id, 'created', client.name, { ...cameAndWent([], client.numbers.map((n) => n.number)), ...more });
  return { httpStatus: 201, body: { client: view(client, actor) } };
}

export async function createClient(actor: Actor, input: ClientInput, by: Saving = {}): Promise<Answer> {
  const answer = await prisma.$transaction(async (tx): Promise<Answer | null> => {
    if (by.id) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`client:${by.id}`}, 0))`;
      if (await tx.client.findUnique({ where: { id: by.id }, select: { id: true } })) return null;
    }
    return insertClient(tx, actor, input, by);
  }, PATIENT);
  // This very client was added already and its answer got lost: what the screen says now is saved on it.
  return answer ?? updateClient(actor, by.id!, { version: 1, editor: by.editor }, input);
}

/** The bonds for a number that leaves the client. Which number it was stays in their history. */
async function moveBonds(tx: Prisma.TransactionClient, actor: Actor, gone: { id: string; number: string }, to?: { id: string; number: string }) {
  const bonds = await tx.clientBond.findMany({ where: { numberId: gone.id }, select: { id: true, clientId: true } });
  if (bonds.length === 0) return;
  await tx.clientBond.updateMany({ where: { numberId: gone.id }, data: { numberId: to?.id ?? null, version: { increment: 1 }, lastEditor: null } });
  await tx.auditLog.createMany({ data: bonds.map((b) => ({
    orgId: actor.orgId, userId: actor.id, via: 'APP', action: to ? 'bond.number_corrected' : 'bond.number_removed', entityType: 'bond', entityId: b.id,
    newValue: { clientId: b.clientId, was: { importerNumber: maskNumber(gone.number) }, ...(to && { importerNumber: maskNumber(to.number) }) },
  })) });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Saves the whole client as the screen has it, unless somebody saved it since. */
export async function updateClient(actor: Actor, id: string, by: Saving, input: ClientInput): Promise<Answer> {
  const { numbers: _numbers, contacts, payerUnitNumber, ...fields } = input;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
    const before = await tx.client.findFirst({ where: { id, orgId: actor.orgId }, include: WITH });
    if (!before) return NOT_FOUND;
    if (isStale(by, before)) return { httpStatus: 409, body: STALE };

    const next = numberRows(input);
    const pick = (list: typeof next) => list.map(({ number, numberType, nameOnFile, isMain }) => ({ number, numberType, nameOnFile, isMain })).sort((a, b) => a.number.localeCompare(b.number));
    const numbersChanged = !same(pick(before.numbers), pick(next));
    const contactsChanged = !same(before.contacts.map(({ name, role, email, phone }) => ({ name, role, email, phone })), contacts.map(({ name, role, email, phone }) => ({ name, role, email, phone })));
    const punChanged = payerUnitNumber !== undefined && payerUnitNumber !== currentPun(clientOwner(id), before.payerUnitNumberEnc);
    if (punChanged && !MAY_SET_PUN.includes(actor.role)) return PUN_NOT_ALLOWED;
    const changed = [
      // A field the screen left out stays as it is.
      ...Object.keys(fields).filter((key) => fields[key as keyof typeof fields] !== undefined && !same(before[key as keyof typeof fields], fields[key as keyof typeof fields])),
      ...(punChanged ? ['payerUnitNumber'] : []),
      ...(numbersChanged ? ['numbers'] : []), ...(contactsChanged ? ['contacts'] : []),
    ];
    if (changed.length === 0) return { httpStatus: 200, body: { client: view(before, actor) } };

    const wanted = next.map((n) => n.number);
    if (numbersChanged) {
      const taken = await takenBy(tx, actor.orgId, input, id);
      if (taken) return taken;
      // A number that stays or is corrected keeps its row: bonds point at it.
      const free = before.numbers.filter((b) => !wanted.includes(b.number));
      const rows = next.map((n, i) => {
        const same = before.numbers.find((b) => b.number === n.number);
        const corrected = free.findIndex((b) => b.id === input.numbers[i].id);
        return { n, kept: same ?? (corrected >= 0 ? free.splice(corrected, 1)[0] : undefined) };
      });
      for (const gone of free) {
        // Corrected to a number that was there already: its bonds are for that one.
        const to = rows[input.numbers.findIndex((n) => n.id === gone.id)]?.kept;
        await moveBonds(tx, actor, gone, to);
      }
      await tx.clientImporterNumber.deleteMany({ where: { id: { in: free.map((b) => b.id) } } });
      for (const { n, kept } of rows) {
        if (kept) await tx.clientImporterNumber.update({ where: { id: kept.id }, data: n });
        else await tx.clientImporterNumber.create({ data: { ...n, orgId: actor.orgId, clientId: id } });
      }
    }
    if (contactsChanged) {
      await tx.clientContact.deleteMany({ where: { clientId: id } });
      await tx.clientContact.createMany({ data: contacts.map((c, position) => ({ ...c, clientId: id, position })) });
    }
    const pun = punChanged ? (payerUnitNumber ? sealPun(clientOwner(id), payerUnitNumber) : NO_PUN) : {};
    const client = await tx.client.update({ where: { id }, data: { ...fields, ...pun, version: { increment: 1 }, lastEditor: by.editor ?? null }, include: WITH });
    await audit(tx, actor, id, 'updated', client.name, { changed, ...cameAndWent(before.numbers.map((n) => n.number), wanted) });
    return { httpStatus: 200, body: { client: view(client, actor) } };
  }, PATIENT);
}

/** Archived clients stay, with everything on them; restoring brings them back. */
export async function setArchived(actor: Actor, id: string, archive: boolean): Promise<Answer> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.client.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: archive ? null : { not: null } },
      data: { archivedAt: archive ? new Date() : null, version: { increment: 1 }, lastEditor: null },
    });
    const client = await tx.client.findFirst({ where: { id, orgId: actor.orgId }, include: WITH });
    if (!client) return NOT_FOUND;
    if (count > 0) await audit(tx, actor, id, archive ? 'archived' : 'restored', client.name);
    return { httpStatus: 200, body: { client: view(client, actor) } };
  });
}
