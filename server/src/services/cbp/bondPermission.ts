/**
 * Written permission to use another party's bond on an in-bond
 * (docs/specs/native-inbond.md, P2-3). A company has one per bonded carrier,
 * and every in-bond with that carrier shows it. A missing one is a warning and
 * never stops a send. Nothing here is sent to CBP, and nothing is ever erased.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { InbondBondPermission, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { day, pastDay, text, withoutSsn } from '../clients/clientRecords.js';
import type { Answer } from '../clients/clients.js';
import { asDay, today } from '../clients/powerDates.js';
import type { StoredFile } from '../documents/filingDocuments.js';
import { isStale, STALE } from '../editRecord.js';
import { record, type HistoryActor } from '../history/record.js';

type Db = Prisma.TransactionClient;
const LINKED = 'bond_permission';
const MAX_FILES = 20;
const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Permission not found' } };

/** With an own bond the other fields are not on the screen, so nothing in them can be wrong. */
export const permissionSchema = z.preprocess((v) => ((v as { own?: unknown } | null)?.own === true ? { own: true } : v), z.object({
  own: z.boolean({ required_error: 'Say whose bond it is.', invalid_type_error: 'Say whose bond it is.' }),
  givenBy: text(255),
  givenOn: z.preprocess((v) => v || null, pastDay('Enter the date it was given.').nullable()),
  expiresOn: z.preprocess((v) => v || null, day('Enter a date.').nullable()),
}).superRefine((p, ctx) => {
  if (p.own) return;
  if (!p.givenBy) ctx.addIssue({ code: 'custom', path: ['givenBy'], message: 'Enter who gave it.' });
  if (!p.givenOn) ctx.addIssue({ code: 'custom', path: ['givenOn'], message: 'Enter the date it was given.' });
  if (p.givenOn && p.givenOn.getUTCFullYear() < 1950) ctx.addIssue({ code: 'custom', path: ['givenOn'], message: 'Check the year.' });
  if (p.givenOn && p.expiresOn && p.expiresOn < p.givenOn) ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'This is before it was given.' });
}));
export type PermissionInput = z.output<typeof permissionSchema>;

/** 12-3456789 and 123456789 are the same carrier. */
export function carrierKey(id: unknown): string | null {
  return typeof id === 'string' ? id.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12) || null : null;
}
const keyOf = (payload: unknown) => carrierKey((payload as { bondedCarrierId?: unknown } | null)?.bondedCarrierId);

const files = (db: Db, id: string) => db.document.findMany({
  where: { deletedAt: null, links: { some: { entityType: LINKED, entityId: id } } }, orderBy: { createdAt: 'asc' }, select: { id: true, fileName: true, fileSizeBytes: true },
});

async function view(db: Db, p: InbondBondPermission) {
  return {
    id: p.id, version: p.version, own: p.own, givenBy: p.givenBy && withoutSsn(p.givenBy), givenOn: p.givenOn && asDay(p.givenOn), expiresOn: p.expiresOn && asDay(p.expiresOn),
    status: p.own ? 'own' : p.expiresOn && p.expiresOn < today() ? 'expired' : 'valid',
    files: (await files(db, p.id)).map((f) => ({ id: f.id, fileName: withoutSsn(f.fileName), size: f.fileSizeBytes })),
  };
}
const answer = async (db: Db, httpStatus: number, p: InbondBondPermission): Promise<Answer> => ({ httpStatus, body: { permission: await view(db, p) } });
const live = (db: Db, orgId: string, key: string) => db.inbondBondPermission.findFirst({ where: { orgId, carrierKey: key, deletedAt: null } });

/** What an in-bond shows. Null while it names no bonded carrier. */
export async function permissionFor(orgId: string, payload: unknown) {
  const key = keyOf(payload);
  if (!key) return null;
  const p = await live(prisma, orgId, key);
  return p ? view(prisma, p) : { status: 'none', files: [] };
}

/**
 * On the in-bond where it was done. The carrier's number may be a Social
 * Security number: only its last four, also where somebody typed it.
 */
function log(db: Db, by: HistoryActor, filingId: string, action: string, { id, carrierKey: key }: InbondBondPermission, more: Prisma.InputJsonObject = {}) {
  const short = `•${key.slice(-4)}`;
  const typed = new RegExp([...key].join('[-. ]?'), 'gi');
  const details = JSON.parse(JSON.stringify(more).replace(typed, short)) as Prisma.InputJsonObject;
  return record(db, by, { action: `inbond.${action}`, entityType: 'inbond_filing', entityId: filingId, details: { permissionId: id, carrier: short, ...details } });
}

/** What the screen showed. `carrierId`: the bonded carrier. `permissionId`: nothing when it showed no permission. */
interface Opened { version: number; editor?: string; carrierId: string; permissionId?: string }

/** Whether the screen shows the one there is now. Without an id it adds one: that it is there already is only fine when this tab added it and the answer got lost. */
function shows(opened: Opened, now: InbondBondPermission | null): boolean {
  if (!opened.permissionId) return !now || (!!opened.editor && opened.editor === now.lastEditor);
  return opened.permissionId === now?.id && !isStale(opened, now);
}

export async function savePermission(by: HistoryActor, filingId: string, opened: Opened, input: PermissionInput): Promise<Answer> {
  return prisma.$transaction(async (db): Promise<Answer> => {
    const filing = await db.inbondFiling.findFirst({ where: { id: filingId, orgId: by.orgId }, select: { payload: true } });
    if (!filing) return { httpStatus: 404, body: { error: 'In-bond filing not found' } };
    const key = keyOf(filing.payload);
    if (!key || key !== carrierKey(opened.carrierId)) return { httpStatus: 409, body: STALE };
    // Two people who add the first one at once: the second sees it.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${LINKED}:${by.orgId}:${key}`}, 0))`;
    // One that is being removed: wait, and see that it is gone.
    await db.$queryRaw`SELECT 1 FROM inbond_bond_permissions WHERE org_id = ${by.orgId}::uuid AND carrier_key = ${key} AND deleted_at IS NULL FOR UPDATE`;
    const before = await live(db, by.orgId, key);
    if (!shows(opened, before)) return { httpStatus: 409, body: STALE };
    const entered = { own: input.own, givenBy: input.givenBy, givenOn: input.givenOn, expiresOn: input.expiresOn, lastEditor: opened.editor ?? null };
    const p = before
      ? await db.inbondBondPermission.update({ where: { id: before.id }, data: { ...entered, version: { increment: 1 } } })
      : await db.inbondBondPermission.create({ data: { ...entered, orgId: by.orgId, carrierKey: key, createdById: by.userId } });
    const facts = (x: InbondBondPermission) => ({ own: x.own, givenBy: x.givenBy, givenOn: x.givenOn && asDay(x.givenOn), expiresOn: x.expiresOn && asDay(x.expiresOn) });
    await log(db, by, filingId, 'permission_saved', p, { ...facts(p), ...(before && { was: facts(before) }) });
    return answer(db, 200, p);
  });
}

/** The one a request names, held until the transaction ends. Both it and the in-bond are the company's own. */
async function held(db: Db, orgId: string, filingId: string, id: string) {
  await db.$queryRaw`SELECT 1 FROM inbond_bond_permissions WHERE id = ${id}::uuid AND org_id = ${orgId}::uuid FOR UPDATE`;
  const [filing, p] = await Promise.all([
    db.inbondFiling.findFirst({ where: { id: filingId, orgId }, select: { id: true } }),
    db.inbondBondPermission.findFirst({ where: { id, orgId, deletedAt: null } }),
  ]);
  return filing && p;
}
export const missingPermission = async (orgId: string, filingId: string, id: string): Promise<Answer | null> =>
  ((await prisma.$transaction((db) => held(db, orgId, filingId, id))) ? null : NOT_FOUND);

/** For one added by mistake. It and its files are hidden, not erased. */
export async function removePermission(by: HistoryActor, filingId: string, id: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const p = await held(db, by.orgId, filingId, id);
    if (!p) return NOT_FOUND;
    const theirs = await files(db, id);
    const gone = { deletedAt: new Date() };
    await db.document.updateMany({ where: { id: { in: theirs.map((f) => f.id) } }, data: { ...gone, deletedById: by.userId } });
    await db.inbondBondPermission.update({ where: { id }, data: gone });
    await log(db, by, filingId, 'permission_removed', p, { files: theirs.map((f) => f.fileName) });
    return { httpStatus: 200, body: { removed: true } };
  });
}

/** `kept` is false when the stored file is not needed: refused, or there already. */
export async function addPermissionFile(by: HistoryActor, filingId: string, id: string, file: StoredFile): Promise<Answer & { kept: boolean }> {
  const sha256 = createHash('sha256').update(await readFile(file.path)).digest('hex');
  return prisma.$transaction(async (db) => {
    const p = await held(db, by.orgId, filingId, id);
    if (!p) return { ...NOT_FOUND, kept: false };
    // The same file again, because an answer got lost or by mistake: once is enough.
    if (await db.documentLink.findFirst({ where: { entityType: LINKED, entityId: id, document: { sha256, deletedAt: null } } })) return { ...await answer(db, 200, p), kept: false };
    if ((await files(db, id)).length >= MAX_FILES) return { httpStatus: 409, body: { error: `Up to ${MAX_FILES} files can be added here.` }, kept: false };
    const doc = await db.document.create({
      data: {
        orgId: by.orgId, fileName: file.name, fileType: file.type, fileSizeBytes: file.size, sha256, storagePath: file.storedAs, uploadedById: by.userId,
        documentType: LINKED, links: { create: { entityType: LINKED, entityId: id } },
      },
    });
    await log(db, by, filingId, 'file_added', p, { documentId: doc.id, fileName: doc.fileName });
    return { ...await answer(db, 201, p), kept: true };
  });
}

const fileOf = (db: Db, orgId: string, id: string, documentId: string) =>
  db.document.findFirst({ where: { id: documentId, orgId, deletedAt: null, links: { some: { entityType: LINKED, entityId: id } } } });

/** Whoever gets it takes it: that is in the history before the file leaves. */
export async function takePermissionFile(by: HistoryActor, filingId: string, id: string, documentId: string) {
  return prisma.$transaction(async (db) => {
    const p = await held(db, by.orgId, filingId, id);
    const doc = p && await fileOf(db, by.orgId, id, documentId);
    if (!p || !doc) return null;
    await log(db, by, filingId, 'file_downloaded', p, { documentId, fileName: doc.fileName });
    return doc;
  });
}

/** Hidden, not erased. */
export async function removePermissionFile(by: HistoryActor, filingId: string, id: string, documentId: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const p = await held(db, by.orgId, filingId, id);
    const doc = p && await fileOf(db, by.orgId, id, documentId);
    if (!p || !doc) return { httpStatus: 404, body: { error: 'File not found' } };
    await db.document.update({ where: { id: documentId }, data: { deletedAt: new Date(), deletedById: by.userId } });
    await log(db, by, filingId, 'file_removed', p, { documentId, fileName: doc.fileName });
    return answer(db, 200, p);
  });
}
