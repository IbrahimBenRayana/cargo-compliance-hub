/**
 * What an organization's PGA records have in common (parties, products): the
 * screen names a new one, so a retry never adds a second; a change made on an
 * old page is refused; each change is in the history with what stood before;
 * and a removed one is hidden, not erased.
 */
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import type { Actor, Answer, Saving } from '../clients/clients.js';
import { isStale, STALE } from '../editRecord.js';

export type Db = Prisma.TransactionClient;
interface Base { id: string; version: number; lastEditor: string | null }
interface Rows<R> {
  findUnique(q: object): Promise<R | null>;
  findFirst(q: object): Promise<R | null>;
  findMany(q: object): Promise<R[]>;
  count(q: object): Promise<number>;
  create(q: object): Promise<R>;
  update(q: object): Promise<R>;
}

export const searchSchema = z.object({
  search: z.string().trim().max(100).default(''),
  htsNumber: z.string().trim().max(20).default('').transform((v) => v.replace(/\D/g, '')),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(1).max(50).default(25),
});
export type Search = z.output<typeof searchSchema>;

/** The database reads % and _ as "anything". */
export const contains = (search: string) => ({ contains: search.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const });

export interface Kind<R extends Base, I extends object> {
  /** Its name in the history. */
  entity: string;
  rows(db: Db): Rows<R>;
  include?: object;
  one: string;
  many: string;
  /** In a sentence: "Party not found". */
  what: string;
  order: object[];
  matches(search: Search): object;
  /** What was typed, read back from the record. */
  typed(r: R): I;
  /** How the record stores it; `replacing` when there is one already. */
  stored(input: I, replacing: boolean): object;
  view(r: R): object;
  /** What only the database can tell about what was typed. */
  refuse?(db: Db, orgId: string, input: I): Promise<Answer | null>;
  /** Beside the record in an answer about one. */
  beside?(db: Db, orgId: string, r: R): Promise<object>;
}

export function pgaBook<R extends Base, I extends object>(kind: Kind<R, I>) {
  const { entity, rows, include } = kind;
  const NOT_FOUND: Answer = { httpStatus: 404, body: { error: `${kind.what} not found` } };
  const answer = async (db: Db, actor: Actor, httpStatus: number, r: R): Promise<Answer> =>
    ({ httpStatus, body: { [kind.one]: kind.view(r), ...await kind.beside?.(db, actor.orgId, r) } });
  const find = (db: Db, actor: Actor, id: string) => rows(db).findFirst({ where: { id, orgId: actor.orgId, deletedAt: null }, include });
  const audit = (db: Db, actor: Actor, id: string, action: string, newValue: object, oldValue?: object) =>
    db.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, via: 'APP', action: `${entity}.${action}`, entityType: entity, entityId: id, newValue, ...(oldValue && { oldValue }) } });
  /** One save of a record at a time. */
  const hold = (db: Db, id: string) => db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${entity}:${id}`}, 0))`;

  async function update(actor: Actor, id: string, by: Saving, input: I): Promise<Answer> {
    return prisma.$transaction(async (db) => {
      await hold(db, id);
      const before = await find(db, actor, id);
      if (!before) return NOT_FOUND;
      if (isStale(by, before)) return { httpStatus: 409, body: STALE };
      const was = kind.typed(before);
      const changed = (Object.keys(input) as (keyof I)[]).filter((k) => JSON.stringify(was[k]) !== JSON.stringify(input[k]));
      if (changed.length === 0) return answer(db, actor, 200, before);
      const refused = await kind.refuse?.(db, actor.orgId, input);
      if (refused) return refused;
      const r = await rows(db).update({ where: { id }, data: { ...kind.stored(input, true), version: { increment: 1 }, lastEditor: by.editor ?? null }, include });
      const only = (from: I) => Object.fromEntries(changed.map((k) => [k, from[k]]));
      await audit(db, actor, id, 'updated', only(input), only(was));
      return answer(db, actor, 200, r);
    });
  }

  return {
    async search(actor: Actor, input: Search): Promise<Answer> {
      const where = { orgId: actor.orgId, deletedAt: null, ...kind.matches(input) };
      const { page, pageSize } = input;
      const [found, total] = await Promise.all([
        rows(prisma).findMany({ where, include, orderBy: kind.order, skip: (page - 1) * pageSize, take: pageSize }),
        rows(prisma).count({ where }),
      ]);
      return { httpStatus: 200, body: { [kind.many]: found.map(kind.view), pagination: { page, pageSize, total } } };
    },

    async get(actor: Actor, id: string): Promise<Answer> {
      const r = await find(prisma, actor, id);
      return r ? answer(prisma, actor, 200, r) : NOT_FOUND;
    },

    async create(actor: Actor, by: Saving & { id: string }, input: I): Promise<Answer> {
      const made = await prisma.$transaction(async (db): Promise<Answer | null> => {
        await hold(db, by.id);
        if (await rows(db).findUnique({ where: { id: by.id } })) return null;
        const refused = await kind.refuse?.(db, actor.orgId, input);
        if (refused) return refused;
        const r = await rows(db).create({ data: { ...kind.stored(input, false), id: by.id, orgId: actor.orgId, createdById: actor.id, lastEditor: by.editor ?? null }, include });
        await audit(db, actor, r.id, 'added', input);
        return answer(db, actor, 201, r);
      });
      // It was added already and the answer got lost: what the screen says now is saved on it.
      return made ?? update(actor, by.id, { version: 1, editor: by.editor }, input);
    },

    update,

    async remove(actor: Actor, id: string): Promise<Answer> {
      return prisma.$transaction(async (db) => {
        await hold(db, id);
        const r = await find(db, actor, id);
        if (!r) return NOT_FOUND;
        await rows(db).update({ where: { id }, data: { deletedAt: new Date() } });
        await audit(db, actor, id, 'removed', kind.typed(r));
        return { httpStatus: 200, body: { removed: true } };
      });
    },
  };
}
