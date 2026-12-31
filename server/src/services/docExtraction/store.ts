/**
 * Document extraction: the stored side. Creating a run, reading it in the
 * background, serving its result, recording what the user decided, deleting
 * it. Every query is bounded by the caller's organization in the query itself.
 *
 * Nothing here writes a filing's fields. Applying an extraction to a filing
 * means: remember which filing, and attach the files to it as documents. The
 * values reach the filing only when the user saves the wizard, as today.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import logger from '../../config/logger.js';
import { record, type HistoryActor } from '../history/record.js';
import { extractForIsf, ExtractionRefused } from './index.js';
import { reserve } from './limits.js';
import { readerModel } from './read.js';
import type { ExtractionOutput, FilingType } from './types.js';

/** Bumped when the pipeline changes in a way that makes old results not comparable. */
// 2: a value longer than the ISF form takes is Check (TOO_LONG), no longer Filled.
// 3: a party name or city the print leaves open is Check, even when both splits agree.
// 4: a port's state or country must match whole; some port suggestions change.
// 5: recall work: more addresses, cargo lines and voyage fields are Filled; lines are cut at column starts.
// 6: hidden PDF text is dropped (G6); scans and photos are read through OCR when it is configured.
export const PIPELINE_VERSION = '6';

/** Where uploads live: the same folder filing documents use, so a file can become one without moving. */
export const uploadsDir = () => path.resolve(process.cwd(), 'uploads');
const pagesDir = (extractionId: string) => path.join(uploadsDir(), 'extractions', extractionId);
/** Built from two ids we generated and a number: nothing the user typed reaches a path. */
export const pageImagePath = (extractionId: string, documentId: string, page: number) =>
  path.join(pagesDir(extractionId), `${documentId}-${page}.png`);

/** A read stuck longer than this is marked failed by the sweep. */
export const STUCK_AFTER_MS = 5 * 60_000;
const MAX_RUNNING = 2;

export interface UploadedFile {
  originalName: string;
  /** File name under uploadsDir(), as the upload middleware stored it. */
  storedName: string;
  mime: string;
  size: number;
}

const WITH_DOCUMENTS = { documents: { orderBy: { createdAt: 'asc' as const } } };
export type StoredExtraction = Prisma.DocumentExtractionGetPayload<{ include: typeof WITH_DOCUMENTS }>;

export async function createExtraction(input: {
  orgId: string; userId: string; filingType: FilingType; filingId?: string; files: UploadedFile[];
}): Promise<StoredExtraction> {
  const documents = await Promise.all(input.files.map(async (f) => ({
    orgId: input.orgId,
    fileName: f.originalName.slice(0, 255),
    fileType: f.mime,
    fileSizeBytes: f.size,
    sha256: createHash('sha256').update(await readFile(path.join(uploadsDir(), f.storedName))).digest('hex'),
    storagePath: f.storedName,
  })));
  return prisma.documentExtraction.create({
    data: {
      orgId: input.orgId, userId: input.userId, filingType: input.filingType, filingId: input.filingId ?? null,
      status: 'queued', pipelineVersion: PIPELINE_VERSION,
      expiresAt: new Date(Date.now() + env.DOC_RETENTION_DAYS * 86_400_000),
      documents: { create: documents },
    },
    include: WITH_DOCUMENTS,
  });
}

/** The extraction, if it belongs to this organization. */
export async function getExtraction(id: string, orgId: string): Promise<StoredExtraction | null> {
  const row = await prisma.documentExtraction.findFirst({ where: { id, orgId }, include: WITH_DOCUMENTS });
  return row && (await withoutDeleted([row]))[0];
}

/** Leaves out the files whose document was deleted from the filing. What was read from them is in the filing by now, and stays. */
async function withoutDeleted(rows: StoredExtraction[]): Promise<StoredExtraction[]> {
  const ids = rows.flatMap((r) => r.documents.flatMap((d) => d.filingDocumentId ?? []));
  if (ids.length === 0) return rows;
  const deleted = await prisma.filingDocument.findMany({ where: { id: { in: ids }, deletedAt: { not: null } }, select: { id: true } });
  const gone = new Set(deleted.map((d) => d.id));
  return rows.map((r) => ({ ...r, documents: r.documents.filter((d) => !d.filingDocumentId || !gone.has(d.filingDocumentId)) }));
}

/**
 * Reviews that can be opened again, newest first. For a filing: that filing's
 * runs. Otherwise: the caller's own runs that were never applied to anything.
 */
export async function listExtractions(who: { orgId: string; userId: string }, filingId?: string): Promise<StoredExtraction[]> {
  const open = { in: ['queued', 'reading', 'ready'] };
  return withoutDeleted(await prisma.documentExtraction.findMany({
    where: filingId
      ? { orgId: who.orgId, filingId, status: open }
      : { orgId: who.orgId, userId: who.userId, filingId: null, appliedAt: null, status: open },
    include: WITH_DOCUMENTS, orderBy: { createdAt: 'desc' }, take: 3,
  }));
}

// ─── Reading, in the background ───────────────────────────

let active = 0;
const waiting: Array<() => void> = [];
async function slot(): Promise<() => void> {
  if (active >= MAX_RUNNING) await new Promise<void>((resolve) => waiting.push(resolve));
  active += 1;
  return () => {
    active -= 1;
    waiting.shift()?.();
  };
}

const htsExists = async (hts6: string) =>
  (await prisma.htsRateLine.findFirst({ where: { htsNumber: { startsWith: hts6 } }, select: { htsNumber: true } })) !== null;

/**
 * Reads the extraction's documents and stores the proposals. Never throws:
 * whatever goes wrong ends as status `failed` with a fixed reason code.
 */
export async function runExtraction(id: string): Promise<void> {
  const done = await slot();
  const started = Date.now();
  try {
    const row = await prisma.documentExtraction.findUnique({ where: { id }, include: WITH_DOCUMENTS });
    if (!row || row.status !== 'queued') return;
    await prisma.documentExtraction.update({ where: { id }, data: { status: 'reading' } });

    const inputs = await Promise.all(row.documents.map(async (d) => ({
      id: d.id, fileName: d.fileName, mime: d.fileType, bytes: await readFile(path.join(uploadsDir(), d.storagePath)),
    })));
    let output: ExtractionOutput;
    try {
      output = await extractForIsf(inputs, { filingType: row.filingType as FilingType, userId: row.userId ?? 'system' }, {
        htsExists,
        ingested: async (doc) => {
          await mkdir(pagesDir(id), { recursive: true });
          // Only pages we rendered ourselves are kept. An uploaded image is not served back as it came;
          // it gets a page image when images are re-encoded for reading (with OCR).
          await Promise.all(doc.pages.filter((p) => p.imageMime === 'image/png' && doc.mime === 'application/pdf')
            .map((p) => writeFile(pageImagePath(id, doc.id, p.number), p.image)));
        },
      });
    } catch (err) {
      const failure = err instanceof ExtractionRefused ? err.code : 'READER_UNAVAILABLE';
      logger.warn({ extractionId: id, failure, err: err instanceof Error ? err.message : String(err) }, '[DocExtraction] failed');
      await prisma.documentExtraction.update({ where: { id }, data: { status: 'failed', failure, latencyMs: Date.now() - started } });
      return;
    }

    await prisma.$transaction([
      ...(output.documents ?? []).map((d) => prisma.extractionDocument.updateMany({
        where: { id: d.id, extractionId: id }, data: { detectedType: d.kind, pages: d.pages },
      })),
      prisma.documentExtraction.update({
        where: { id },
        data: {
          status: 'ready', model: readerModel(), latencyMs: Date.now() - started,
          pages: output.usage?.pages ?? 0, inputTokens: output.usage?.inputTokens ?? 0, outputTokens: output.usage?.outputTokens ?? 0,
          result: { fields: output.fields, notices: output.notices, missing: output.missing ?? [], crossChecks: output.crossChecks ?? [] } as unknown as Prisma.InputJsonValue,
        },
      }),
    ]);
  } catch (err) {
    logger.error({ extractionId: id, err: err instanceof Error ? err.message : String(err) }, '[DocExtraction] run crashed');
    await prisma.documentExtraction.updateMany({ where: { id, status: { in: ['queued', 'reading'] } }, data: { status: 'failed', failure: 'INTERNAL' } }).catch(() => undefined);
  } finally {
    done();
  }
}

/** Starts the read without making the request wait, and frees the user's slot when it ends. */
export function startExtraction(id: string, release: () => void): void {
  void runExtraction(id).finally(release);
}

/** Claims a usage slot, stores the run and starts reading. Throws DocLimitError when a limit is reached. */
export async function submitExtraction(input: Parameters<typeof createExtraction>[0]): Promise<StoredExtraction> {
  const release = await reserve({ userId: input.userId, orgId: input.orgId });
  try {
    const row = await createExtraction(input);
    startExtraction(row.id, release);
    return row;
  } catch (err) {
    release();
    throw err;
  }
}

// ─── What the user decided ────────────────────────────────

export interface Decision {
  path: string;
  action: 'accepted' | 'edited' | 'rejected';
}

/**
 * Records the user's decisions and, when a filing is named, attaches the files
 * to it as documents. Safe to call twice: a file is attached once. Returns
 * null when the extraction or the filing is not this organization's, or the
 * extraction already belongs to a different filing.
 */
export async function recordDecisions(
  id: string, who: { orgId: string; userId: string } & Partial<HistoryActor>, input: { filingId?: string; decisions: Decision[] },
): Promise<StoredExtraction | null> {
  const row = await getExtraction(id, who.orgId);
  if (!row) return null;
  // A run started from, or applied to, a filing stays with that filing.
  if (row.filingId && input.filingId && input.filingId !== row.filingId) return null;
  const filingId = input.filingId ?? row.filingId ?? undefined;
  if (filingId) {
    const filing = await prisma.filing.findFirst({ where: { id: filingId, orgId: who.orgId }, select: { id: true } });
    if (!filing) return null;
  }
  const saved = await prisma.$transaction(async (tx) => {
    // First, so that it is held: a delete or another save at the same moment waits, and then sees this one.
    const { count } = await tx.documentExtraction.updateMany({
      where: { id, orgId: who.orgId, ...(filingId ? { OR: [{ filingId: null }, { filingId }] } : {}) },
      data: {
        decisions: input.decisions as unknown as Prisma.InputJsonValue,
        ...(filingId ? { filingId, appliedAt: row.appliedAt ?? new Date(), expiresAt: null } : {}),
      },
    });
    if (count === 0) return false;
    if (!filingId) return true;
    const files = [];
    for (const d of (await tx.documentExtraction.findFirst({ where: { id, orgId: who.orgId }, include: WITH_DOCUMENTS }))!.documents.filter((x) => !x.filingDocumentId)) {
      const documentType = FILING_DOCUMENT_TYPE[d.detectedType ?? ''] ?? 'other';
      const attached = await tx.filingDocument.create({
        data: { filingId, uploadedById: who.userId, fileName: d.fileName, fileType: d.fileType, fileSizeBytes: d.fileSizeBytes, storagePath: d.storagePath, documentType },
      });
      await tx.document.update({ where: { id: attached.id }, data: { sha256: d.sha256 } });
      await tx.extractionDocument.updateMany({ where: { id: d.id, extractionId: id }, data: { filingDocumentId: attached.id } });
      files.push({ id: attached.id, name: d.fileName, type: documentType });
    }
    if (files.length > 0) await record(tx, { via: 'APP', ...who }, { action: 'document.uploaded', entityType: 'filing', entityId: filingId, details: { files } });
    return true;
  });
  if (!saved) return null;
  return getExtraction(id, who.orgId);
}

const FILING_DOCUMENT_TYPE: Record<string, string> = {
  bill_of_lading_house: 'bol', bill_of_lading_master: 'bol', bill_of_lading: 'bol',
  commercial_invoice: 'commercial_invoice', packing_list: 'packing_list',
};

// ─── Deleting ─────────────────────────────────────────────

async function removeFiles(row: StoredExtraction): Promise<void> {
  // A file that became a filing document belongs to the filing now and stays.
  await Promise.all(row.documents.filter((d) => !d.filingDocumentId)
    .map((d) => unlink(path.join(uploadsDir(), d.storagePath)).catch(() => undefined)));
  await rm(pagesDir(row.id), { recursive: true, force: true });
}

/**
 * Deletes the extraction and its files. Once applied to a filing it is that
 * filing's record of where its values came from, and goes only with the filing.
 */
export async function deleteExtraction(id: string, orgId: string): Promise<'deleted' | 'not_found' | 'applied'> {
  const row = await getExtraction(id, orgId);
  if (!row) return 'not_found';
  if (row.appliedAt) return 'applied';
  const { count } = await prisma.documentExtraction.deleteMany({ where: { id, orgId, appliedAt: null } });
  // Applied to a filing in between: the files are the filing's now.
  if (count === 0) return (await getExtraction(id, orgId)) ? 'applied' : 'not_found';
  await removeFiles(row);
  return 'deleted';
}

/**
 * Housekeeping: a read that has been running too long is marked failed, and
 * extractions that were never applied to a filing are deleted, with their
 * files, once they expire.
 */
export async function sweepExtractions(now = new Date()): Promise<{ timedOut: number; expired: number }> {
  const stuck = await prisma.documentExtraction.updateMany({
    where: { status: { in: ['queued', 'reading'] }, updatedAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
    data: { status: 'failed', failure: 'TIMED_OUT' },
  });
  const expired = await prisma.documentExtraction.findMany({
    where: { expiresAt: { lt: now }, appliedAt: null }, include: WITH_DOCUMENTS, take: 200,
  });
  for (const row of expired) {
    const { count } = await prisma.documentExtraction.deleteMany({ where: { id: row.id, appliedAt: null } });
    if (count === 1) await removeFiles(row);
  }
  return { timedOut: stuck.count, expired: expired.length };
}
