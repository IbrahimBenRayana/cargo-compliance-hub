/**
 * A client's powers of attorney and their files. Nothing is ever erased: a
 * broker must keep them until revoked, and for years after (19 CFR 111.23(b)).
 * Nothing here tells CBP anything.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ClientPowerOfAttorney, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../config/database.js';
import { isStale, STALE } from '../editRecord.js';
import type { Actor, Answer, Saving } from './clients.js';
import { asDay, lastDay, statusOf, today } from './powerDates.js';

const text = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const day = (missing: string) => z.string({ required_error: missing, invalid_type_error: missing }).date(missing).transform((v) => new Date(v));

export const powerSchema = z.object({
  kind: z.enum(['GENERAL', 'LIMITED'], { errorMap: () => ({ message: 'Choose what it covers.' }) }),
  scope: text(500),
  signerName: z.string().trim().min(1, 'Enter who signed it.').max(255),
  signerTitle: text(255),
  signedOn: day('Enter the date it was signed.').refine((d) => d <= today(), 'This date is in the future.').refine((d) => d.getUTCFullYear() >= 1950, 'Check the year.'),
  expiresOn: z.preprocess((v) => v || null, day('Enter a date.').nullable()),
}).superRefine((p, ctx) => {
  if (p.expiresOn && p.expiresOn < p.signedOn) ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'This is before it was signed.' });
  if (p.kind === 'LIMITED' && !p.scope) ctx.addIssue({ code: 'custom', path: ['scope'], message: 'Say what it covers.' });
}).transform((p) => ({ ...p, scope: p.kind === 'LIMITED' ? p.scope : null }));
export type PowerInput = z.output<typeof powerSchema>;

export const revokeSchema = z.object({
  version: z.number().int(),
  revokedOn: day('Enter the date it was revoked.').refine((d) => d <= today(), 'This date is in the future.'),
  note: text(500),
});

const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Power of attorney not found' } };
const REVOKED: Answer = { httpStatus: 409, body: { error: 'This power of attorney was revoked, so it can no longer be changed.', code: 'REVOKED' } };
const ENTITY = 'power_of_attorney';
const MAX_FILES = 20;

type Db = Prisma.TransactionClient;
type Files = Array<{ id: string; fileName: string; fileSizeBytes: number; documentType: string; createdAt: Date }>;

async function filesOf(db: Db, ids: string[]): Promise<Map<string, Files>> {
  const links = await db.documentLink.findMany({
    where: { entityType: ENTITY, entityId: { in: ids }, document: { deletedAt: null } }, orderBy: { createdAt: 'asc' },
    select: { entityId: true, document: { select: { id: true, fileName: true, fileSizeBytes: true, documentType: true, createdAt: true } } },
  });
  const files = new Map<string, Files>();
  for (const { entityId, document } of links) files.set(entityId, [...(files.get(entityId) ?? []), document]);
  return files;
}

function view(p: ClientPowerOfAttorney, legalForm: string | null, files: Files = []) {
  const last = lastDay(p, legalForm);
  return {
    id: p.id, version: p.version, kind: p.kind, scope: p.scope, signerName: p.signerName, signerTitle: p.signerTitle,
    signedOn: asDay(p.signedOn), expiresOn: p.expiresOn && asDay(p.expiresOn), revokedOn: p.revokedOn && asDay(p.revokedOn), revokedNote: p.revokedNote,
    status: statusOf(p, legalForm), lastDay: last && asDay(last.on), twoYearLimit: !!last?.twoYearLimit,
    files: files.map((f) => ({ id: f.id, fileName: f.fileName, size: f.fileSizeBytes, revocation: f.documentType === 'poa_revocation' })),
  };
}
const answer = async (db: Db, httpStatus: number, p: ClientPowerOfAttorney, legalForm: string | null): Promise<Answer> =>
  ({ httpStatus, body: { power: view(p, legalForm, (await filesOf(db, [p.id])).get(p.id)) } });

function audit(db: Db, actor: Actor, p: { id: string; clientId: string }, action: string, newValue: object = {}) {
  return db.auditLog.create({ data: { orgId: actor.orgId, userId: actor.id, action: `power_of_attorney.${action}`, entityType: ENTITY, entityId: p.id, newValue: { clientId: p.clientId, ...newValue } } });
}

export async function listPowers(actor: Actor, clientId: string): Promise<Answer> {
  const client = await prisma.client.findFirst({ where: { id: clientId, orgId: actor.orgId }, select: { legalForm: true } });
  if (!client) return { httpStatus: 404, body: { error: 'Client not found' } };
  const powers = await prisma.clientPowerOfAttorney.findMany({ where: { clientId, orgId: actor.orgId, deletedAt: null }, orderBy: [{ signedOn: 'desc' }, { createdAt: 'desc' }] });
  const files = await filesOf(prisma, powers.map((p) => p.id));
  const shown = powers.map((p) => view(p, client.legalForm, files.get(p.id)));
  const order = { valid: 0, ending: 0, unsure: 1, expired: 2, revoked: 2 };
  return { httpStatus: 200, body: { powers: shown.sort((a, b) => order[a.status] - order[b.status]) } };
}

/** The one a request names, held until the transaction ends. */
async function held(db: Db, actor: Actor, clientId: string, id: string) {
  await db.$queryRaw`SELECT 1 FROM client_powers_of_attorney WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
  return db.clientPowerOfAttorney.findFirst({ where: { id, clientId, orgId: actor.orgId, deletedAt: null }, include: { client: { select: { legalForm: true } } } });
}

export async function createPower(actor: Actor, clientId: string, by: Saving & { id: string }, input: PowerInput): Promise<Answer> {
  const made = await prisma.$transaction(async (db): Promise<Answer | null> => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`power:${by.id}`}, 0))`;
    if (await db.clientPowerOfAttorney.findUnique({ where: { id: by.id }, select: { id: true } })) return null;
    const client = await db.client.findFirst({ where: { id: clientId, orgId: actor.orgId }, select: { legalForm: true } });
    if (!client) return { httpStatus: 404, body: { error: 'Client not found' } };
    const p = await db.clientPowerOfAttorney.create({ data: { ...input, id: by.id, lastEditor: by.editor ?? null, orgId: actor.orgId, clientId, createdById: actor.id } });
    await audit(db, actor, p, 'added', { signedOn: asDay(p.signedOn), expiresOn: p.expiresOn && asDay(p.expiresOn) });
    return answer(db, 201, p, client.legalForm);
  });
  // It was added already and the answer got lost: what the screen says now is saved on it.
  return made ?? updatePower(actor, clientId, by.id, { version: 1, editor: by.editor }, input);
}

export async function updatePower(actor: Actor, clientId: string, id: string, by: Saving, input: PowerInput): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const before = await held(db, actor, clientId, id);
    if (!before) return NOT_FOUND;
    if (before.revokedOn) return REVOKED;
    if (isStale(by, before)) return { httpStatus: 409, body: STALE };
    const changed = (Object.keys(input) as Array<keyof PowerInput>).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(input[k]));
    if (changed.length === 0) return answer(db, 200, before, before.client.legalForm);
    const p = await db.clientPowerOfAttorney.update({ where: { id }, data: { ...input, version: { increment: 1 }, lastEditor: by.editor ?? null } });
    await audit(db, actor, p, 'updated', { changed, signedOn: asDay(p.signedOn), expiresOn: p.expiresOn && asDay(p.expiresOn) });
    return answer(db, 200, p, before.client.legalForm);
  });
}

export async function revokePower(actor: Actor, clientId: string, id: string, { version, revokedOn, note }: z.output<typeof revokeSchema>): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const before = await held(db, actor, clientId, id);
    if (!before) return NOT_FOUND;
    if (before.revokedOn) return asDay(before.revokedOn) === asDay(revokedOn) && before.revokedNote === note ? answer(db, 200, before, before.client.legalForm) : REVOKED;
    if (version !== before.version) return { httpStatus: 409, body: STALE };
    if (revokedOn < before.signedOn) return { httpStatus: 422, body: { error: 'This is before it was signed.', code: 'INVALID', issues: [{ field: 'revokedOn', message: 'This is before it was signed.' }] } };
    const p = await db.clientPowerOfAttorney.update({ where: { id }, data: { revokedOn, revokedNote: note, version: { increment: 1 }, lastEditor: null } });
    await audit(db, actor, p, 'revoked', { revokedOn: asDay(revokedOn) });
    return answer(db, 200, p, before.client.legalForm);
  });
}

/** For one added by mistake. It and its files are hidden, not erased. */
export async function removePower(actor: Actor, clientId: string, id: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const p = await held(db, actor, clientId, id);
    if (!p) return NOT_FOUND;
    const files = (await filesOf(db, [id])).get(id) ?? [];
    await db.document.updateMany({ where: { id: { in: files.map((f) => f.id) } }, data: { deletedAt: new Date(), deletedById: actor.id } });
    await db.clientPowerOfAttorney.update({ where: { id }, data: { deletedAt: new Date() } });
    await audit(db, actor, p, 'removed', { files: files.map((f) => f.fileName) });
    return { httpStatus: 200, body: { removed: true } };
  });
}

export const powerExists = async (actor: Actor, clientId: string, id: string) =>
  !!(await prisma.clientPowerOfAttorney.findFirst({ where: { id, clientId, orgId: actor.orgId, deletedAt: null }, select: { id: true } }));

export interface Upload { path: string; storedAs: string; name: string; type: string; size: number; revocation: boolean }

/** `kept` is false when the stored file is not needed: refused, or there already. */
export async function addFile(actor: Actor, clientId: string, id: string, file: Upload): Promise<Answer & { kept: boolean }> {
  const sha256 = createHash('sha256').update(await readFile(file.path)).digest('hex');
  return prisma.$transaction(async (db) => {
    const p = await held(db, actor, clientId, id);
    if (!p) return { ...NOT_FOUND, kept: false };
    // The same file again, because an answer got lost or by mistake: once is enough.
    const there = await db.documentLink.findFirst({ where: { entityType: ENTITY, entityId: id, document: { sha256, deletedAt: null } } });
    if (there) return { ...(await answer(db, 200, p, p.client.legalForm)), kept: false };
    if (((await filesOf(db, [id])).get(id)?.length ?? 0) >= MAX_FILES) return { httpStatus: 409, body: { error: `A power of attorney can have up to ${MAX_FILES} files.` }, kept: false };
    const doc = await db.document.create({
      data: {
        orgId: actor.orgId, fileName: file.name, fileType: file.type, fileSizeBytes: file.size, sha256, storagePath: file.storedAs, uploadedById: actor.id,
        documentType: p.revokedOn && file.revocation ? 'poa_revocation' : 'power_of_attorney', links: { create: { entityType: ENTITY, entityId: id } },
      },
    });
    await audit(db, actor, p, 'file_added', { documentId: doc.id, fileName: doc.fileName });
    return { ...(await answer(db, 201, p, p.client.legalForm)), kept: true };
  });
}

const linked = (actor: Actor, clientId: string, id: string, documentId: string) => async (db: Db) =>
  (await db.clientPowerOfAttorney.findFirst({ where: { id, clientId, orgId: actor.orgId, deletedAt: null }, select: { id: true } }))
  && db.document.findFirst({ where: { id: documentId, orgId: actor.orgId, deletedAt: null, links: { some: { entityType: ENTITY, entityId: id } } } });

export const getFile = (actor: Actor, clientId: string, id: string, documentId: string) => linked(actor, clientId, id, documentId)(prisma);

/** Hidden, not erased. */
export async function removeFile(actor: Actor, clientId: string, id: string, documentId: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const p = await held(db, actor, clientId, id);
    const doc = p && await linked(actor, clientId, id, documentId)(db);
    if (!p || !doc) return { httpStatus: 404, body: { error: 'File not found' } };
    await db.document.update({ where: { id: doc.id }, data: { deletedAt: new Date(), deletedById: actor.id } });
    await audit(db, actor, p, 'file_removed', { documentId: doc.id, fileName: doc.fileName });
    return answer(db, 200, p, p.client.legalForm);
  });
}
