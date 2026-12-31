/**
 * The file of a stored document, as it may go to CBP (docs/specs/dis.md,
 * "Limits at first"). It has to be the file that was uploaded, byte for byte:
 * CBP wants unaltered copies, and the message log only keeps its checksum.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import type { DisExtension } from '../../abi-engine/dis/index.js';
import { uploadsDir } from '../docExtraction/store.js';

export const DIS_FILE_LIMIT = 10 * 1024 * 1024;
const TYPES: Record<string, DisExtension> = { 'application/pdf': 'PDF', 'image/jpeg': 'JPG', 'image/png': 'PNG' };

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The words are for the person sending. */
export class DisFileError extends Error {}

/** Throws DisFileError when it may not be sent. */
export async function readFileForCbp(document: { storagePath: string; sha256: string | null; fileSizeBytes: number }, uploads = uploadsDir()): Promise<{ bytes: Buffer; extension: DisExtension; sha256: string }> {
  if (document.fileSizeBytes > DIS_FILE_LIMIT) throw new DisFileError('This file is larger than 10 MB. Send a smaller copy.');
  // Not checked yet: without its checksum nobody can say that it is still the same file.
  if (!document.sha256) throw new DisFileError('This file is still being checked. Try again in a minute.');
  const file = path.resolve(uploads, document.storagePath);
  if (!file.startsWith(path.resolve(uploads) + path.sep)) throw new Error('A document is stored outside the uploads folder');
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new DisFileError('This file is missing on our server. Upload it again.');
  }
  if (bytes.length !== document.fileSizeBytes || sha256(bytes) !== document.sha256) throw new DisFileError('This file is no longer the one that was uploaded, so it was not sent. Upload it again.');
  const extension = TYPES[(await fileTypeFromBuffer(bytes))?.mime ?? ''];
  if (!extension) throw new DisFileError('CBP takes PDF, JPG and PNG files. Save it as PDF.');
  return { bytes, extension, sha256: document.sha256 };
}
