/**
 * Document extraction, step 1 (ingest): the shapes ingest produces and the
 * errors it raises. Kept apart from pdfPages.ts so that the server process
 * never loads the PDF library: only the worker thread that parses a file does.
 */
import type { Box } from './types.js';

export interface PageLine {
  /** Stable within a document: "p1.l12". The reader cites these. */
  id: string;
  text: string;
  box: Box;
}

export interface IngestedPage {
  /** 1-based. */
  number: number;
  /** Where the lines came from. `none` = no text layer; OCR fills these in later. */
  textSource: 'text_layer' | 'ocr' | 'none';
  lines: PageLine[];
  /**
   * G6: lines in the PDF's text that do not show on the rendered page (white on white, painted over,
   * drawn in the page colour). They are left out of `lines`, so nothing can read them; this counts them.
   */
  hiddenLines?: number;
  /** The page as an image: a PNG we rendered from a PDF, or the uploaded image itself. */
  image: Buffer;
  imageMime: 'image/png' | 'image/jpeg' | 'image/webp';
  imageWidth: number;
  imageHeight: number;
}

export type IngestErrorCode =
  | 'UNSUPPORTED_TYPE'
  | 'ENCRYPTED'
  | 'TOO_MANY_PAGES'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_TOO_SMALL'
  | 'UNREADABLE'
  | 'TIMEOUT';

export class IngestError extends Error {
  constructor(public readonly code: IngestErrorCode, message: string) {
    super(message);
    this.name = 'IngestError';
  }
}
