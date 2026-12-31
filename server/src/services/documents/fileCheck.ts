/**
 * Whether the stored files are still what was uploaded. Each new one is read
 * once for its checksum; after that every file is read again within a month,
 * some each night, and our staff hear of one that is gone or was changed.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { Document } from '@prisma/client';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';
import { tellStaff } from '../cbp/failingMessages.js';
import { uploadsDir } from '../docExtraction/store.js';

const BATCH = 100;
const DAY = 86_400_000;
/** Every file is read again after this many days. */
const EVERY = 25;
/** What a night reads at least, however few there are. */
const AT_LEAST = 200;
/** In one email. */
const LISTED = 50;

const FILE = { id: true, orgId: true, storagePath: true, fileSizeBytes: true, sha256: true, checkedAt: true } as const;
type Stored = Pick<Document, keyof typeof FILE>;
type Problem = 'missing' | 'size' | 'changed' | 'unreadable';

/** Its checksum now, and what is wrong with it. */
async function read(d: Stored, uploads: string): Promise<{ sha256?: string; problem: Problem | null }> {
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of createReadStream(path.join(uploads, d.storagePath))) { hash.update(chunk as Buffer); size += (chunk as Buffer).length; }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { problem: 'missing' };
    // Damaged, or nothing about the file itself: it is tried again each night. The others are read all the same.
    logger.error({ err, documentId: d.id }, '[Documents] A stored file could not be read');
    return { problem: 'unreadable' };
  }
  const sha256 = hash.digest('hex');
  return { sha256, problem: size !== d.fileSizeBytes ? 'size' : d.sha256 && d.sha256 !== sha256 ? 'changed' : null };
}

/** New uploads, and the documents that were there before checksums were kept. */
export async function checkNewFiles(uploads = uploadsDir()): Promise<{ checked: number; problems: number }> {
  const documents = await prisma.document.findMany({ where: { sha256: null, fileProblem: null }, orderBy: { createdAt: 'asc' }, take: BATCH, select: FILE });
  let problems = 0;
  for (const d of documents) {
    const { sha256, problem } = await read(d, uploads);
    if (problem) {
      problems += 1;
      logger.error({ documentId: d.id, fileProblem: problem }, '[Documents] A stored file is not what was uploaded');
    }
    await prisma.document.update({ where: { id: d.id }, data: problem ? { fileProblem: problem } : { sha256 } });
  }
  return { checked: documents.length, problems };
}

/** Each night: the files whose turn it is, and those with a problem, which can have been put back. */
export async function checkFilesAgain(uploads = uploadsDir(), now = new Date()): Promise<{ checked: number; problems: number }> {
  const due = new Date(now.getTime() - EVERY * DAY);
  const all = await prisma.document.count();
  const [troubled, turn] = await Promise.all([
    prisma.document.findMany({ where: { fileProblem: { not: null } }, select: FILE }),
    prisma.document.findMany({
      where: { sha256: { not: null }, fileProblem: null, OR: [{ checkedAt: null }, { checkedAt: { lt: due } }] },
      orderBy: [{ checkedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }], take: Math.max(AT_LEAST, Math.ceil(all / (EVERY - 1))), select: FILE,
    }),
  ]);
  let problems = 0;
  const tell: Array<{ id: string; line: string }> = [];
  for (const d of [...troubled, ...turn]) {
    const { sha256, problem } = await read(d, uploads);
    if (!problem) {
      await prisma.document.update({ where: { id: d.id }, data: { sha256, fileProblem: null, checkedAt: now } });
      continue;
    }
    problems += 1;
    logger.error({ documentId: d.id, fileProblem: problem }, '[Documents] A stored file is not what was uploaded');
    // Its date is when our staff were told, so that they hear of it again after a month and not each night.
    await prisma.document.update({ where: { id: d.id }, data: { fileProblem: problem } });
    if (!d.checkedAt || d.checkedAt < due) tell.push({ id: d.id, line: `${problem}: document ${d.id}, organization ${d.orgId}` });
  }
  if (tell.length > 0) {
    const told = await tellStaff(`${tell.length} stored ${tell.length === 1 ? 'document is' : 'documents are'} not what was uploaded`,
      'The file is missing, cannot be read, or was changed after its upload. Brokers must keep these for years. Put the file back from the off-site copy and find out what happened to it.', [...tell.slice(0, LISTED).map((t) => t.line), ...(tell.length > LISTED ? [`And ${tell.length - LISTED} more: see file_problem in the table documents.`] : [])]);
    if (!told) throw new Error('Our staff could not be told about stored files with a problem; tried again tomorrow.');
    await prisma.document.updateMany({ where: { id: { in: tell.map((t) => t.id) } }, data: { checkedAt: now } });
  }
  return { checked: troubled.length + turn.length, problems };
}
