/**
 * What the records kept on a client have in common (powers of attorney,
 * importer checks, bonds, suppliers): the screen names a new one, so a retry never adds a
 * second; a change made on an old page is refused; each change is in the
 * history; and nothing is ever erased, not the record and not its files.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Prisma, type Client } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { isStale, STALE } from '../editRecord.js';
import { maskNumber, PATIENT, type Actor, type Answer, type Saving } from './clients.js';
import { today } from './powerDates.js';

export const text = (max: number) => z.string().trim().max(max, `Use ${max.toLocaleString('en-US')} characters or fewer.`).nullish().transform((v) => v || null);
export const day = (missing: string) => z.string({ required_error: missing, invalid_type_error: missing }).date(missing).transform((v) => new Date(v));
export const pastDay = (missing: string) => day(missing).refine((d) => d <= today(), 'This date is in the future.');

/** A Social Security number somebody typed into a note or a file name: only its last four digits. */
export const withoutSsn = (s: string) => s.replace(/(?<!\d)\d{3}([- ])\d{2}\1(\d{4})(?!\d)/g, '***-**-$2');
/** Nor an EIN or a CBP-assigned number: for viewers and the history. */
const withoutNumbers = (s: string) => withoutSsn(s).replace(/(?<![\dA-Za-z-])(\d{2}-\d{7}[0-9A-Z]{0,2}|\d{6}-\d{5})(?![\dA-Za-z])/g, maskNumber);
/** In every text of an answer or a history entry. */
export function masked<T>(v: T): T {
  if (typeof v === 'string') return withoutNumbers(v) as T;
  if (Array.isArray(v)) return v.map(masked) as T;
  if (v && typeof v === 'object' && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)])) as T;
  return v;
}

export type Db = Prisma.TransactionClient;
export type Owner = Pick<Client, 'legalForm'>;
export type RecordFile = { id: string; fileName: string; fileSizeBytes: number; documentType: string };
export interface Upload { path: string; storedAs: string; name: string; type: string; size: number; revocation: boolean }
interface Base { id: string; clientId: string; version: number; lastEditor: string | null }
interface Rows<R> {
  findUnique(q: object): Promise<R | null>;
  findFirst(q: object): Promise<(R & { client: Owner }) | null>;
  findMany(q: object): Promise<R[]>;
  create(q: object): Promise<R>;
  update(q: object): Promise<R>;
}

export interface Kind<R extends Base, I extends object, V extends object> {
  /** Its name in the history and on its files. */
  entity: string;
  table: string;
  rows(db: Db): Rows<R>;
  /** One, and several, in an answer. */
  one: string;
  many: string;
  /** In a sentence: "Power of attorney not found". */
  what: string;
  newestFirst: object[];
  view(r: R, owner: Owner, files: RecordFile[]): V;
  /** The order they are shown in, if not newest first. */
  arrange?(shown: V[]): V[];
  /** What the history says about it each time. */
  facts(r: R, db: Db): object | Promise<object>;
  /** What only the database can tell about what was typed. The client is held while it asks. */
  refuse?(db: Db, clientId: string, input: I, before?: R): Promise<Answer | null>;
  /** Why it can no longer be changed. */
  closed?(r: R): Answer | null;
  documentType?(r: R, file: Upload): string;
}

const MAX_FILES = 20;
const CLIENT_NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Client not found' } };

export function clientRecords<R extends Base, I extends object, V extends object>(kind: Kind<R, I, V>) {
  const { entity, rows } = kind;
  const NOT_FOUND: Answer = { httpStatus: 404, body: { error: `${kind.what} not found` } };

  async function filesOf(db: Db, ids: string[]) {
    const links = await db.documentLink.findMany({
      where: { entityType: entity, entityId: { in: ids }, document: { deletedAt: null } }, orderBy: { createdAt: 'asc' },
      select: { entityId: true, document: { select: { id: true, fileName: true, fileSizeBytes: true, documentType: true } } },
    });
    const files = new Map<string, RecordFile[]>();
    for (const { entityId, document } of links) files.set(entityId, [...(files.get(entityId) ?? []), { ...document, fileName: withoutSsn(document.fileName) }]);
    return files;
  }
  const answer = async (db: Db, httpStatus: number, r: R, owner: Owner): Promise<Answer> =>
    ({ httpStatus, body: { [kind.one]: kind.view(r, owner, (await filesOf(db, [r.id])).get(r.id) ?? []) } });
  const audit = (db: Db, actor: Actor, r: R, action: string, newValue: object = {}) =>
    db.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, via: 'APP', action: `${entity}.${action}`, entityType: entity, entityId: r.id, newValue: { clientId: r.clientId, ...masked(newValue) } } });
  const find = (db: Db, actor: Actor, clientId: string, id: string) =>
    rows(db).findFirst({ where: { id, clientId, orgId: actor.orgId, deletedAt: null }, include: { client: { select: { legalForm: true } } } });

  /** The one a request names, held until the transaction ends. */
  async function held(db: Db, actor: Actor, clientId: string, id: string) {
    await db.$queryRaw`SELECT 1 FROM ${Prisma.raw(kind.table)} WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
    return find(db, actor, clientId, id);
  }

  /**
   * Held against a save of the client, which may take away an importer number a
   * bond points at. Always before the record itself, as that save does it.
   */
  const holdClient = async (db: Db, actor: Actor, clientId: string) => kind.refuse && db.$queryRaw`SELECT 1 FROM clients WHERE id = ${clientId}::uuid AND org_id = ${actor.orgId}::uuid FOR KEY SHARE`;

  async function update(actor: Actor, clientId: string, id: string, by: Saving, input: I): Promise<Answer> {
    return prisma.$transaction(async (db) => {
      await holdClient(db, actor, clientId);
      const before = await held(db, actor, clientId, id);
      if (!before) return NOT_FOUND;
      const closed = kind.closed?.(before);
      if (closed) return closed;
      if (isStale(by, before)) return { httpStatus: 409, body: STALE };
      const refused = await kind.refuse?.(db, clientId, input, before);
      if (refused) return refused;
      const changed = Object.entries(input).filter(([k, v]) => JSON.stringify(before[k as keyof R]) !== JSON.stringify(v)).map(([k]) => k);
      if (changed.length === 0) return answer(db, 200, before, before.client);
      const r = await rows(db).update({ where: { id }, data: { ...input, version: { increment: 1 }, lastEditor: by.editor ?? null } });
      // These records are kept for years: a correction does not wipe out what stood there.
      const was = Object.fromEntries(changed.map((k) => [k, before[k as keyof R]]));
      await audit(db, actor, r, 'updated', { changed, was, ...await kind.facts(r, db) });
      return answer(db, 200, r, before.client);
    }, PATIENT);
  }

  return {
    async list(actor: Actor, clientId: string): Promise<Answer> {
      const owner = await prisma.client.findFirst({ where: { id: clientId, orgId: actor.orgId }, select: { legalForm: true } });
      if (!owner) return CLIENT_NOT_FOUND;
      const found = await rows(prisma).findMany({ where: { clientId, orgId: actor.orgId, deletedAt: null }, orderBy: kind.newestFirst });
      const files = await filesOf(prisma, found.map((r) => r.id));
      const shown = found.map((r) => kind.view(r, owner, files.get(r.id) ?? []));
      const all = kind.arrange?.(shown) ?? shown;
      return { httpStatus: 200, body: { [kind.many]: actor.role === 'viewer' ? masked(all) : all } };
    },

    async create(actor: Actor, clientId: string, by: Saving & { id: string }, input: I): Promise<Answer> {
      const made = await prisma.$transaction(async (db): Promise<Answer | null> => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${entity}:${by.id}`}, 0))`;
        if (await rows(db).findUnique({ where: { id: by.id } })) return null;
        await holdClient(db, actor, clientId);
        const owner = await db.client.findFirst({ where: { id: clientId, orgId: actor.orgId }, select: { legalForm: true } });
        if (!owner) return CLIENT_NOT_FOUND;
        const refused = await kind.refuse?.(db, clientId, input);
        if (refused) return refused;
        const r = await rows(db).create({ data: { ...input, id: by.id, lastEditor: by.editor ?? null, orgId: actor.orgId, clientId, createdById: actor.id } });
        await audit(db, actor, r, 'added', await kind.facts(r, db));
        return answer(db, 201, r, owner);
      }, PATIENT);
      // It was added already and the answer got lost: what the screen says now is saved on it.
      return made ?? update(actor, clientId, by.id, { version: 1, editor: by.editor }, input);
    },

    update,

    /** One step in its life other than a correction. `step` answers why not, or what to store. */
    async change(actor: Actor, clientId: string, id: string, version: number, action: string, step: (r: R) => { same: true } | { refuse: Answer } | { data: Partial<R>; facts: object }): Promise<Answer> {
      return prisma.$transaction(async (db) => {
        const before = await held(db, actor, clientId, id);
        if (!before) return NOT_FOUND;
        const next = step(before);
        if ('same' in next) return answer(db, 200, before, before.client);
        const closed = kind.closed?.(before);
        if (closed) return closed;
        if (version !== before.version) return { httpStatus: 409, body: STALE };
        if ('refuse' in next) return next.refuse;
        const r = await rows(db).update({ where: { id }, data: { ...next.data, version: { increment: 1 }, lastEditor: null } });
        await audit(db, actor, r, action, next.facts);
        return answer(db, 200, r, before.client);
      });
    },

    /** For one added by mistake. It and its files are hidden, not erased. */
    async remove(actor: Actor, clientId: string, id: string): Promise<Answer> {
      return prisma.$transaction(async (db) => {
        const r = await held(db, actor, clientId, id);
        if (!r) return NOT_FOUND;
        const files = (await filesOf(db, [id])).get(id) ?? [];
        await db.document.updateMany({ where: { id: { in: files.map((f) => f.id) } }, data: { deletedAt: new Date(), deletedById: actor.id } });
        await rows(db).update({ where: { id }, data: { deletedAt: new Date() } });
        await audit(db, actor, r, 'removed', { files: files.map((f) => f.fileName) });
        return { httpStatus: 200, body: { removed: true } };
      });
    },

    /** Null when it is there. */
    missing: async (actor: Actor, clientId: string, id: string): Promise<Answer | null> => ((await find(prisma, actor, clientId, id)) ? null : NOT_FOUND),

    /** `kept` is false when the stored file is not needed: refused, or there already. */
    async addFile(actor: Actor, clientId: string, id: string, file: Upload): Promise<Answer & { kept: boolean }> {
      const sha256 = createHash('sha256').update(await readFile(file.path)).digest('hex');
      return prisma.$transaction(async (db) => {
        const r = await held(db, actor, clientId, id);
        if (!r) return { ...NOT_FOUND, kept: false };
        // The same file again, because an answer got lost or by mistake: once is enough.
        const there = await db.documentLink.findFirst({ where: { entityType: entity, entityId: id, document: { sha256, deletedAt: null } } });
        if (there) return { ...(await answer(db, 200, r, r.client)), kept: false };
        if (((await filesOf(db, [id])).get(id)?.length ?? 0) >= MAX_FILES) return { httpStatus: 409, body: { error: `Up to ${MAX_FILES} files can be added here.` }, kept: false };
        const doc = await db.document.create({
          data: {
            orgId: actor.orgId, fileName: file.name, fileType: file.type, fileSizeBytes: file.size, sha256, storagePath: file.storedAs, uploadedById: actor.id,
            documentType: kind.documentType?.(r, file) ?? entity, links: { create: { entityType: entity, entityId: id } },
          },
        });
        await audit(db, actor, r, 'file_added', { documentId: doc.id, fileName: doc.fileName });
        return { ...(await answer(db, 201, r, r.client)), kept: true };
      });
    },

    /** Whoever gets it takes it: that is in the history before the file leaves. */
    async getFile(actor: Actor, clientId: string, id: string, documentId: string) {
      const [r, doc] = await Promise.all([find(prisma, actor, clientId, id), fileOf(prisma, actor, clientId, id, documentId)]);
      if (!r || !doc) return null;
      await audit(prisma, actor, r, 'file_downloaded', { documentId: doc.id, fileName: doc.fileName });
      return doc;
    },

    /** Hidden, not erased. */
    async removeFile(actor: Actor, clientId: string, id: string, documentId: string): Promise<Answer> {
      return prisma.$transaction(async (db) => {
        const r = await held(db, actor, clientId, id);
        const doc = r && await fileOf(db, actor, clientId, id, documentId);
        if (!r || !doc) return { httpStatus: 404, body: { error: 'File not found' } };
        await db.document.update({ where: { id: doc.id }, data: { deletedAt: new Date(), deletedById: actor.id } });
        await audit(db, actor, r, 'file_removed', { documentId: doc.id, fileName: doc.fileName });
        return answer(db, 200, r, r.client);
      });
    },
  };

  async function fileOf(db: Db, actor: Actor, clientId: string, id: string, documentId: string) {
    if (!await find(db, actor, clientId, id)) return null;
    return db.document.findFirst({ where: { id: documentId, orgId: actor.orgId, deletedAt: null, links: { some: { entityType: entity, entityId: id } } } });
  }
}
