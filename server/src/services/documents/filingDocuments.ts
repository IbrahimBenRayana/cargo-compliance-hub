/**
 * The papers of a filing: an ISF, an entry, an in-bond or an air waybill.
 * Nothing is ever erased. Before the first send one can be taken out of sight;
 * from then on it can only be marked as replaced, and stays readable.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { ANSWERED_AFTER_ALL } from '../cbp/airAmsVerdicts.js';
import { prisma } from '../../config/database.js';
import { masked, withoutSsn } from '../clients/clientRecords.js';
import type { Answer } from '../clients/clients.js';
import { keepUntil } from './keepUntil.js';
import { heldFiling, type FilingKind } from '../deleteDraft.js';
import { uploadsDir } from '../docExtraction/store.js';
import { record, type HistoryActor } from '../history/record.js';

export const DOCUMENT_TYPES = ['commercial_invoice', 'packing_list', 'bol', 'certificate_of_origin', 'agency', 'delivery_order', 'cbp_notice', 'other'] as const;
export const typeSchema = z.enum(DOCUMENT_TYPES).catch('other');
export const reasonSchema = z.object({ reason: z.string({ required_error: 'Say why it is replaced.' }).trim().min(3, 'Say why it is replaced.').max(500, 'Use 500 characters or fewer.') });

export interface StoredFile { path: string; storedAs: string; name: string; type: string; size: number }
const MAX_FILES = 50;
const NOT_FOUND: Answer = { httpStatus: 404, body: { error: 'Filing not found' } };
const NO_DOCUMENT: Answer = { httpStatus: 404, body: { error: 'Document not found' } };

type Db = Prisma.TransactionClient;
const PERSON = { select: { firstName: true, lastName: true, email: true } } as const;
const on = (kind: FilingKind, id: string) => ({ some: { entityType: kind, entityId: id } });
const live = (db: Db, orgId: string, kind: FilingKind, id: string, documentId: string) =>
  db.document.findFirst({ where: { id: documentId, orgId, deletedAt: null, links: on(kind, id) } });
const named = (d: { id: string; fileName: string; documentType: string }) => ({ id: d.id, name: d.fileName, type: d.documentType });

/** `on`: the filing it hangs on. `keepUntil`: once it was sent. An entry shows what its ISF holds as well. */
export async function listDocuments(orgId: string, kind: FilingKind, id: string): Promise<Answer> {
  const held = await heldFiling(prisma, kind, id, orgId, false);
  if (!held) return NOT_FOUND;
  const isf = kind === 'abi_document' ? (await prisma.abiDocument.findUniqueOrThrow({ where: { id }, select: { filingId: true } })).filingId : null;
  const places = [{ entityType: kind as string, entityId: id }, ...(isf ? [{ entityType: 'filing', entityId: isf }] : [])];
  const documents = await prisma.document.findMany({
    where: { orgId, deletedAt: null, links: { some: { OR: places } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: { uploadedBy: PERSON, links: { where: { OR: places } } },
  });
  const atCbp = await sentToCbp(prisma, documents.map((d) => d.id));
  return {
    httpStatus: 200,
    body: {
      sent: held.sent !== null,
      keepUntil: held.sent ? await keepUntil(prisma, kind, id) : null,
      data: documents.map((d) => {
        const own = d.links.some((l) => l.entityId === id);
        return {
          id: d.id, fileName: withoutSsn(d.fileName), fileType: d.fileType, fileSizeBytes: d.fileSizeBytes, documentType: d.documentType, createdAt: d.createdAt, uploadedBy: d.uploadedBy,
          on: own ? { kind, id } : { kind: 'filing', id: isf },
          /** Sent to CBP itself, so it stays also when its filing was not sent. */
          atCbp: atCbp.has(d.id),
          replaced: d.replacedAt && { at: d.replacedAt, reason: masked(d.replacedReason) },
        };
      }),
    },
  };
}

/** `kept`: the stored files that are needed; the others were refused, or are there already. */
export async function addDocuments(by: HistoryActor, kind: FilingKind, id: string, files: StoredFile[], types: string[]): Promise<Answer & { kept: string[] }> {
  const sums = await Promise.all(files.map(async (f) => createHash('sha256').update(await readFile(f.path)).digest('hex')));
  return prisma.$transaction(async (db) => {
    if (!await heldFiling(db, kind, id, by.orgId)) return { ...NOT_FOUND, kept: [] };
    const there = await db.document.findMany({ where: { orgId: by.orgId, deletedAt: null, links: on(kind, id) } });
    const answered = [];
    const made = [];
    const kept: string[] = [];
    for (const [i, file] of files.entries()) {
      // The same file again, because an answer got lost or by mistake: once is enough.
      const same = [...there, ...made].find((d) => d.sha256 === sums[i] && !d.replacedAt);
      if (same) { answered.push(same); continue; }
      const what = { fileName: file.name, fileType: file.type, fileSizeBytes: file.size, storagePath: file.storedAs, documentType: typeSchema.parse(types[i] ?? types[0]) };
      let doc;
      if (kind === 'filing') {
        // Written where the version before this one looks for it; the database copies it to documents.
        const { id: documentId } = await db.filingDocument.create({ data: { ...what, filingId: id, uploadedById: by.userId! } });
        doc = await db.document.update({ where: { id: documentId }, data: { sha256: sums[i] } });
      } else {
        doc = await db.document.create({ data: { ...what, orgId: by.orgId, uploadedById: by.userId, sha256: sums[i], links: { create: { entityType: kind, entityId: id } } } });
      }
      made.push(doc); answered.push(doc); kept.push(file.storedAs);
    }
    // Thrown, so that none of them stays.
    if (there.filter((d) => !d.replacedAt).length + made.length > MAX_FILES) throw new TooMany();
    if (made.length > 0) await record(db, by, { action: 'document.uploaded', entityType: kind, entityId: id, details: { files: made.map(named) } });
    return { httpStatus: made.length > 0 ? 201 : 200, body: { data: answered.map((d) => ({ id: d.id, fileName: withoutSsn(d.fileName) })), count: answered.length }, kept };
  }).catch((err) => {
    if (err instanceof TooMany) return { httpStatus: 409, body: { error: `A filing holds up to ${MAX_FILES} documents.` }, kept: [] };
    throw err;
  });
}
class TooMany extends Error {}

/** Whoever gets it takes it: that is in the history before the file leaves. `missing`: the stored file is gone. */
export async function takeDocument(by: HistoryActor, kind: FilingKind, id: string, documentId: string) {
  const doc = await live(prisma, by.orgId, kind, id, documentId);
  if (doc && !existsSync(path.join(uploadsDir(), doc.storagePath))) return 'missing';
  if (doc) await record(prisma, by, { action: 'document.downloaded', entityType: kind, entityId: id, details: named(doc) });
  return doc;
}

/** Which of them were in a message that left, or may have (docs/specs/dis.md). */
async function sentToCbp(db: Db, documentIds: string[]): Promise<Set<string | null>> {
  const sent = await db.disSubmission.findMany({ where: { documentId: { in: documentIds } }, select: { id: true, documentId: true } });
  const left = await db.cbpTransmission.findMany({ where: { entityType: 'dis_submission', entityId: { in: sent.map((s) => s.id) }, OR: [{ status: { notIn: ['FAILED', 'NOT_RECEIVED'] } }, { status: 'NOT_RECEIVED', lastError: ANSWERED_AFTER_ALL }] }, select: { entityId: true } });
  const ids = new Set(left.map((t) => t.entityId));
  return new Set(sent.filter((s) => ids.has(s.id)).map((s) => s.documentId));
}

/** Out of sight, not erased. */
export async function removeDocument(by: HistoryActor, kind: FilingKind, id: string, documentId: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const held = await heldFiling(db, kind, id, by.orgId);
    const doc = held && await live(db, by.orgId, kind, id, documentId);
    if (!held || !doc) return NO_DOCUMENT;
    if (held.sent) return { httpStatus: 409, body: { error: 'This filing was sent to CBP, so its documents are kept. Mark this one as replaced instead.', code: 'WAS_SENT' } };
    // An entry can have sent a paper of its ISF. A send takes this row too, so it is either done or waits.
    await db.$queryRaw`SELECT id FROM documents WHERE id = ${documentId}::uuid FOR UPDATE`;
    if ((await sentToCbp(db, [documentId])).size > 0) return { httpStatus: 409, body: { error: 'This document was sent to CBP, so it is kept. Mark it as replaced instead.', code: 'WAS_SENT' } };
    const gone = { deletedAt: new Date(), deletedById: by.userId };
    if (kind === 'filing') await db.filingDocument.update({ where: { id: documentId }, data: gone });
    else await db.document.update({ where: { id: documentId }, data: gone });
    await record(db, by, { action: 'document.deleted', entityType: kind, entityId: id, details: named(doc) });
    return { httpStatus: 200, body: { message: 'Document removed' } };
  });
}

export async function replaceDocument(by: HistoryActor, kind: FilingKind, id: string, documentId: string, reason: string): Promise<Answer> {
  return prisma.$transaction(async (db) => {
    const held = await heldFiling(db, kind, id, by.orgId);
    const doc = held && await live(db, by.orgId, kind, id, documentId);
    if (!held || !doc) return NO_DOCUMENT;
    // Asked twice: the first reason stands.
    if (doc.replacedAt) return { httpStatus: 200, body: { message: 'Marked as replaced' } };
    await db.document.update({ where: { id: documentId }, data: { replacedAt: new Date(), replacedById: by.userId, replacedReason: reason } });
    await record(db, by, { action: 'document.replaced', entityType: kind, entityId: id, details: { ...named(doc), reason } });
    return { httpStatus: 200, body: { message: 'Marked as replaced' } };
  });
}
