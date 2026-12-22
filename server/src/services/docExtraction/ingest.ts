/**
 * Document extraction, step 1 (ingest): turn an uploaded file into pages.
 *
 * A file is hostile until shown otherwise. Its type is taken from its bytes,
 * never its name; an image's size is read from its header before anything
 * decodes it; and a PDF is parsed in a worker thread that is killed when it
 * runs past its time or memory limit, so one bad upload cannot stall the
 * server.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { fileTypeFromBuffer } from 'file-type';
import { imageSize } from './imageSize.js';
import type { WorkerReply } from './ingestWorker.js';
import { IngestError, type IngestedPage } from './ingestTypes.js';
import type { InputDocument } from './types.js';

export { IngestError, type IngestedPage, type IngestErrorCode, type PageLine } from './ingestTypes.js';

export interface IngestLimits {
  maxPagesPerDocument: number;
  /** A PDF that takes longer than this to parse is refused. */
  parseTimeoutMs: number;
  workerMemoryMb: number;
  minImageLongSide: number;
  maxImagePixels: number;
}

/** Spec "File types and limits". File size and file count are enforced where the upload arrives. */
export const INGEST_LIMITS: IngestLimits = {
  maxPagesPerDocument: 10,
  parseTimeoutMs: 20_000,
  workerMemoryMb: 512,
  minImageLongSide: 1000,
  maxImagePixels: 50_000_000,
};

export const MAX_FILES_PER_EXTRACTION = 6;
export const MAX_PAGES_PER_EXTRACTION = 30;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export type ReadableMime = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
const READABLE = new Set<string>(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

export interface IngestedDocument {
  id: string;
  fileName: string;
  /** Detected from the bytes. */
  mime: ReadableMime;
  pages: IngestedPage[];
}

function parsePdfInWorker(bytes: Buffer, limits: IngestLimits): Promise<IngestedPage[]> {
  const options = {
    workerData: { bytes: new Uint8Array(bytes), maxPages: limits.maxPagesPerDocument },
    resourceLimits: { maxOldGenerationSizeMb: limits.workerMemoryMb },
  };
  // Compiled, the worker is a .js file beside this one. From source (tsx, vitest) a
  // worker thread does not inherit the TypeScript loader, so a one-line bootstrap
  // registers it before loading the .ts file.
  const here = fileURLToPath(import.meta.url);
  const worker = here.endsWith('.ts')
    ? new Worker(
        `require('tsx/esm/api').register(); import(${JSON.stringify(pathToFileURL(join(dirname(here), 'ingestWorker.ts')).href)});`,
        { ...options, eval: true },
      )
    : new Worker(join(dirname(here), 'ingestWorker.js'), options);
  return new Promise<IngestedPage[]>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new IngestError('TIMEOUT', 'This PDF took too long to read and was stopped.'))),
      limits.parseTimeoutMs,
    );
    worker.once('message', (reply: WorkerReply) => finish(() => {
      if (!reply.ok) reject(new IngestError(reply.code, reply.message));
      // Buffers arrive from the worker as plain byte arrays.
      else resolve(reply.pages.map((p) => ({ ...p, image: Buffer.from(p.image) })));
    }));
    // Out of memory, or a crash inside the parser: the file is refused, the server carries on.
    worker.once('error', () => finish(() => reject(new IngestError('UNREADABLE', 'This PDF could not be read. It may be damaged.'))));
    worker.once('exit', () => finish(() => reject(new IngestError('UNREADABLE', 'This PDF could not be read. It may be damaged.'))));
  });
}

/** One file in, its pages out. Throws IngestError with a sentence fit to show the user. */
export async function ingestDocument(doc: InputDocument, limits: IngestLimits = INGEST_LIMITS): Promise<IngestedDocument> {
  const detected = await fileTypeFromBuffer(doc.bytes);
  if (!detected || !READABLE.has(detected.mime)) {
    throw new IngestError('UNSUPPORTED_TYPE', 'Only PDF, JPEG, PNG and WebP files can be read.');
  }
  const mime = detected.mime as ReadableMime;

  if (mime === 'application/pdf') {
    return { id: doc.id, fileName: doc.fileName, mime, pages: await parsePdfInWorker(doc.bytes, limits) };
  }

  const size = imageSize(doc.bytes, mime);
  if (!size) throw new IngestError('UNREADABLE', 'This image could not be read. It may be damaged.');
  if (size.width * size.height > limits.maxImagePixels) {
    throw new IngestError('IMAGE_TOO_LARGE', 'This image is too large to read. Use one under 50 megapixels.');
  }
  if (Math.max(size.width, size.height) < limits.minImageLongSide) {
    throw new IngestError('IMAGE_TOO_SMALL', `This image is too small to read reliably. Its long side must be at least ${limits.minImageLongSide} pixels.`);
  }
  // An image has no text layer: its lines come from OCR.
  return {
    id: doc.id, fileName: doc.fileName, mime,
    pages: [{ number: 1, textSource: 'none', lines: [], image: doc.bytes, imageMime: mime, imageWidth: size.width, imageHeight: size.height }],
  };
}
