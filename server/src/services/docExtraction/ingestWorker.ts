/**
 * Worker thread for PDF parsing (see ingest.ts). Runs one document and exits.
 * The parent enforces the time limit by terminating this thread, and the
 * memory limit through the worker's resource limits.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { IngestError, type IngestedPage, type IngestErrorCode } from './ingestTypes.js';
import { readPdf } from './pdfPages.js';

export type WorkerReply =
  | { ok: true; pages: IngestedPage[] }
  | { ok: false; code: IngestErrorCode; message: string };

const { bytes, maxPages } = workerData as { bytes: Uint8Array; maxPages: number };

readPdf(bytes, { maxPages })
  .then((pages): WorkerReply => ({ ok: true, pages }))
  .catch((err): WorkerReply => (err instanceof IngestError
    ? { ok: false, code: err.code, message: err.message }
    : { ok: false, code: 'UNREADABLE', message: 'This PDF could not be read. It may be damaged.' }))
  .then((reply) => parentPort!.postMessage(reply));
