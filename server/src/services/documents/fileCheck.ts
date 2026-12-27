/**
 * Reads every stored file once: keeps its checksum, or notes that the file is
 * missing or not the size it was uploaded with. Covers new uploads and the
 * documents that were there before checksums were kept.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../../config/database.js';
import logger from '../../config/logger.js';

const BATCH = 100;

export async function checkNewFiles(uploads = path.resolve(process.cwd(), 'uploads')): Promise<{ checked: number; problems: number }> {
  const documents = await prisma.document.findMany({
    where: { sha256: null, fileProblem: null }, orderBy: { createdAt: 'asc' }, take: BATCH,
    select: { id: true, storagePath: true, fileSizeBytes: true },
  });
  let problems = 0;
  for (const d of documents) {
    let bytes: Buffer | null;
    try {
      bytes = await readFile(path.join(uploads, d.storagePath));
    } catch (err) {
      // Anything but a missing file (a full disk, no permission) says nothing about the document: try again later.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      bytes = null;
    }
    const fileProblem = !bytes ? 'missing' : bytes.length !== d.fileSizeBytes ? 'size' : null;
    if (fileProblem) {
      problems += 1;
      logger.error({ documentId: d.id, fileProblem }, '[Documents] A stored file is not what was uploaded');
    }
    await prisma.document.update({
      where: { id: d.id },
      data: fileProblem ? { fileProblem } : { sha256: createHash('sha256').update(bytes!).digest('hex') },
    });
  }
  return { checked: documents.length, problems };
}
