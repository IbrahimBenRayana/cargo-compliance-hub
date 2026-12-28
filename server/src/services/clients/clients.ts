/**
 * A broker's clients: who they are, their importer numbers and contacts.
 * An importer number belongs to one client of the organization. Lists and
 * audit text never carry a Social Security number, and a viewer sees only the
 * last four digits of any number.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import { prisma } from '../../config/database.js';
import { STALE } from '../editRecord.js';

export interface Actor { id: string; orgId: string; role: string }
export interface Answer { httpStatus: number; body: unknown }

const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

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
  payerUnitNumber: z.string().trim().regex(/^(\d{6})?$/, 'A payer unit number has 6 digits.').nullish().transform((v) => v || null),
  form5106OnFile: z.boolean().nullish().transform((v) => v ?? null),
  form5106Date: z.string().date('Enter a date.').nullish().transform((v) => (v ? new Date(v) : null)),
  numbers: z.array(z.object({
    number: z.string().max(20).transform((raw, ctx) => {
      const known = canonicalImporterNumber(raw);
      if (known) return known;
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
});
export type ClientInput = z.output<typeof clientSchema>;

/** Everything but the last four: 12-3456789 is ••-•••6789. */
export const maskNumber = (number: string) => number.slice(0, -4).replace(/[A-Z0-9]/g, '•') + number.slice(-4);

const WITH = { numbers: { orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }, { number: 'asc' }] }, contacts: { orderBy: { position: 'asc' } } } satisfies Prisma.ClientInclude;
type Full = Prisma.ClientGetPayload<{ include: typeof WITH }>;

const shownTo = (actor: Actor, number: string) => (actor.role === 'viewer' ? maskNumber(number) : number);

function view(client: Full, actor: Actor) {
  const { orgId: _org, createdById: _by, numbers, contacts, form5106Date, ...rest } = client;
  return {
    ...rest,
    form5106Date: form5106Date?.toISOString().slice(0, 10) ?? null,
    numbers: numbers.map((n) => ({ id: n.id, number: shownTo(actor, n.number), numberType: n.numberType, nameOnFile: n.nameOnFile, isMain: n.isMain })),
    contacts: contacts.map(({ id, name, role, email, phone }) => ({ id, name, role, email, phone })),
  };
}

const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Client not found' } };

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
function byNumber(search: string): Prisma.ClientImporterNumberWhereInput[] {
  const typed = search.toUpperCase();
  if (!/^[\d][\dA-Z\s-]*$/.test(typed)) return [];
  // Written as a Social Security number, it is nothing else.
  if (canonicalImporterNumber(typed)?.type === '34') return [{ number: canonicalImporterNumber(typed)!.number }];
  const digits = typed.replace(/[\s-]/g, '');
  const whole = [canonicalImporterNumber(typed)?.number, /^\d{9}$/.test(typed) ? `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}` : undefined];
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
  const numbers = byNumber(search);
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

/** Another client has one of these numbers: say which, so the broker opens that one instead. */
async function takenBy(orgId: string, input: ClientInput, id?: string): Promise<Answer | null> {
  const taken = await prisma.clientImporterNumber.findFirst({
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

/** Writes, and answers with the other client when the database says a number is taken. */
async function unlessTaken(orgId: string, input: ClientInput, id: string | undefined, write: () => Promise<Answer>): Promise<Answer> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      const taken = await takenBy(orgId, input, id);
      if (taken) return taken;
      // The other client let go of the number in between.
      if (attempt >= 3) throw err;
    }
  }
}

/** Exactly one main number, when there are any. */
function numberRows(input: ClientInput) {
  const main = Math.max(0, input.numbers.findIndex((n) => n.isMain));
  return input.numbers.map((n, i) => ({ number: n.number.number, numberType: n.number.type as string, nameOnFile: n.nameOnFile, isMain: i === main }));
}

function audit(tx: Prisma.TransactionClient, actor: Actor, id: string, action: string, name: string, changed?: string[]) {
  return tx.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, action: `client.${action}`, entityType: 'client', entityId: id, newValue: { name, ...(changed && { changed }) } } });
}

export async function createClient(actor: Actor, input: ClientInput): Promise<Answer> {
  const { numbers: _numbers, contacts, ...fields } = input;
  return unlessTaken(actor.orgId, input, undefined, () => prisma.$transaction(async (tx) => {
    const client = await tx.client.create({
      data: {
        ...fields, orgId: actor.orgId, createdById: actor.id,
        numbers: { create: numberRows(input).map((n) => ({ ...n, orgId: actor.orgId })) },
        contacts: { create: contacts.map((c, position) => ({ ...c, position })) },
      },
      include: WITH,
    });
    await audit(tx, actor, client.id, 'created', client.name);
    return { httpStatus: 201, body: { client: view(client, actor) } };
  }));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Saves the whole client as the screen has it, unless somebody saved it since. */
export async function updateClient(actor: Actor, id: string, version: number, input: ClientInput): Promise<Answer> {
  const { numbers: _numbers, contacts, ...fields } = input;
  return unlessTaken(actor.orgId, input, id, () => prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM clients WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
    const before = await tx.client.findFirst({ where: { id, orgId: actor.orgId }, include: WITH });
    if (!before) return NOT_FOUND;
    if (before.version !== version) return { httpStatus: 409, body: STALE };

    const next = numberRows(input);
    const pick = (list: typeof next) => list.map(({ number, numberType, nameOnFile, isMain }) => ({ number, numberType, nameOnFile, isMain })).sort((a, b) => a.number.localeCompare(b.number));
    const numbersChanged = !same(pick(before.numbers), pick(next));
    const contactsChanged = !same(before.contacts.map(({ name, role, email, phone }) => ({ name, role, email, phone })), contacts.map(({ name, role, email, phone }) => ({ name, role, email, phone })));
    const changed = [
      ...Object.keys(fields).filter((key) => !same(before[key as keyof typeof fields], fields[key as keyof typeof fields])),
      ...(numbersChanged ? ['numbers'] : []), ...(contactsChanged ? ['contacts'] : []),
    ];
    if (changed.length === 0) return { httpStatus: 200, body: { client: view(before, actor) } };

    if (numbersChanged) {
      await tx.clientImporterNumber.deleteMany({ where: { clientId: id, number: { notIn: next.map((n) => n.number) } } });
      // A number that stays keeps its row: bonds will point at it.
      for (const n of next) {
        const kept = before.numbers.find((b) => b.number === n.number);
        if (kept) await tx.clientImporterNumber.update({ where: { id: kept.id }, data: n });
        else await tx.clientImporterNumber.create({ data: { ...n, orgId: actor.orgId, clientId: id } });
      }
    }
    if (contactsChanged) {
      await tx.clientContact.deleteMany({ where: { clientId: id } });
      await tx.clientContact.createMany({ data: contacts.map((c, position) => ({ ...c, clientId: id, position })) });
    }
    const client = await tx.client.update({ where: { id }, data: { ...fields, version: { increment: 1 } }, include: WITH });
    await audit(tx, actor, id, 'updated', client.name, changed);
    return { httpStatus: 200, body: { client: view(client, actor) } };
  }));
}

/** Archived clients stay, with everything on them; restoring brings them back. */
export async function setArchived(actor: Actor, id: string, archive: boolean): Promise<Answer> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.client.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: archive ? null : { not: null } },
      data: { archivedAt: archive ? new Date() : null, version: { increment: 1 } },
    });
    const client = await tx.client.findFirst({ where: { id, orgId: actor.orgId }, include: WITH });
    if (!client) return NOT_FOUND;
    if (count > 0) await audit(tx, actor, id, archive ? 'archived' : 'restored', client.name);
    return { httpStatus: 200, body: { client: view(client, actor) } };
  });
}
