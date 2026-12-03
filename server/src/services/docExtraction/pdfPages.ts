/**
 * Document extraction, step 1 (ingest): a PDF's pages as numbered lines with
 * boxes, plus a rendered image of each page.
 *
 * This file does the parsing and is meant to run inside the worker
 * (ingestWorker.ts), where a hostile file can be stopped by time and memory
 * limits. It never runs scripts in the PDF and never fetches anything.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { IngestError, type IngestedPage, type PageLine } from './ingestTypes.js';
import type { Box } from './types.js';

/** pdf.js types its canvas factory loosely; in Node it is backed by @napi-rs/canvas. */
interface CanvasTarget {
  canvas: { width: number; height: number; toBuffer(mime: 'image/png'): Buffer };
  context: { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } };
}
interface CanvasFactory {
  create(width: number, height: number): CanvasTarget;
  destroy(target: CanvasTarget): void;
}

const require = createRequire(import.meta.url);
const PDFJS_DIR = dirname(require.resolve('pdfjs-dist/package.json'));

/** Long side of the rendered page in pixels: about 150 dpi for Letter and A4. */
const RENDER_LONG_SIDE = 1650;

interface Item {
  text: string;
  monospace?: boolean;
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
}

/**
 * A gap wider than about two word spaces starts a new line. A word space is
 * roughly 0.28 of the text height in a proportional font and 0.6 in a
 * monospaced one. Cutting too often is harmless (the reader can cite two
 * lines); cutting too rarely glues a table cell to its neighbour and loses
 * which column a value sits in.
 */
const WORD_SPACE = { proportional: 0.28, monospace: 0.6 };
const COLUMN_GAP_IN_WORD_SPACES = 1.8;
/** Lines that must start at the same place, to the point, before that place counts as the start of a column. */
const COLUMN_EDGE_LINES = 3;
const COLUMN_EDGE_TOLERANCE = 0.5;

/**
 * Groups text items into lines. Items on one baseline form a row; a row is cut
 * at every column gap, so the two columns of a form, or the cells of a table,
 * come out as separate lines instead of one.
 */
export function groupLines(items: Item[], pageNumber: number, pageWidth: number, pageHeight: number): PageLine[] {
  const sorted = items.filter((i) => i.text.trim()).sort((a, b) => a.bottom - b.bottom || a.left - b.left);
  const rows: Item[][] = [];
  for (const item of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].bottom - item.bottom) <= Math.max(row[0].height, item.height) * 0.5) row.push(item);
    else rows.push([item]);
  }
  const segments: Item[][] = [];
  for (const row of rows) {
    row.sort((a, b) => a.left - b.left);
    let current: Item[] = [];
    for (const item of row) {
      const previous = current[current.length - 1];
      const wordSpace = previous?.monospace && item.monospace ? WORD_SPACE.monospace : WORD_SPACE.proportional;
      if (previous && item.left - previous.right > Math.max(previous.height, item.height) * wordSpace * COLUMN_GAP_IN_WORD_SPACES) {
        segments.push(current);
        current = [];
      }
      current.push(item);
    }
    if (current.length) segments.push(current);
  }
  // A column is also where several lines start, one under another. A run that begins exactly there begins a
  // line, even when the text before it on the row ends a word space away: a long name in the left column
  // must not swallow the label at the top of the right one.
  // A word in running text can begin where lines begin somewhere else on the page ("s.r.o." above a field three
  // lines down). So one of those lines has to be the row directly above or below: a column is a stack of lines.
  const starts = segments.map((segment) => segment[0]);
  const columnStart = (item: Item) => {
    const there = starts.filter((s) => Math.abs(s.left - item.left) <= COLUMN_EDGE_TOLERANCE);
    const nextRow = (s: Item) => {
      const apart = Math.abs(s.bottom - item.bottom);
      return apart > Math.max(s.height, item.height) * 0.5 && apart <= Math.max(s.height, item.height) * 1.6;
    };
    return there.length >= COLUMN_EDGE_LINES && there.some(nextRow);
  };
  const cut: Item[][] = [];
  for (const segment of segments) {
    let current: Item[] = [];
    for (const item of segment) {
      const previous = current[current.length - 1];
      if (previous && item.left - previous.right > previous.height * 0.15 && columnStart(item)) {
        cut.push(current);
        current = [];
      }
      current.push(item);
    }
    cut.push(current);
  }

  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return cut.map((segment, index) => {
    let text = '';
    segment.forEach((item, i) => {
      const previous = segment[i - 1];
      // A real gap between runs is a space; runs that touch are one word.
      if (previous && item.left - previous.right > previous.height * 0.15 && !text.endsWith(' ') && !item.text.startsWith(' ')) text += ' ';
      text += item.text;
    });
    return {
      id: `p${pageNumber}.l${index + 1}`,
      text: text.replace(/\s+/g, ' ').trim(),
      box: [
        clamp(Math.min(...segment.map((i) => i.left)) / pageWidth),
        clamp(Math.min(...segment.map((i) => i.top)) / pageHeight),
        clamp(Math.max(...segment.map((i) => i.right)) / pageWidth),
        clamp(Math.max(...segment.map((i) => i.bottom)) / pageHeight),
      ] as Box,
    };
  });
}

async function pageItems(page: PDFPageProxy): Promise<{ items: Item[]; width: number; height: number }> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items: Item[] = [];
  for (const raw of content.items) {
    if (!('str' in raw) || !raw.str) continue;
    const [x, y] = viewport.convertToViewportPoint(raw.transform[4], raw.transform[5]);
    const height = Math.abs(raw.height) || Math.abs(raw.transform[3]) || 8;
    const monospace = /mono|courier/i.test(content.styles[raw.fontName]?.fontFamily ?? '');
    items.push({ text: raw.str, monospace, left: x, right: x + Math.abs(raw.width), top: y - height, bottom: y, height });
  }
  return { items, width: viewport.width, height: viewport.height };
}

/**
 * G6: a line of the text layer shows on the rendered page when its box holds ink, that is, pixels that
 * stand out from the box's own background. White text on white, text painted over, or text in the page
 * colour leaves the box one flat colour. Measured against the box's commonest shade, so white text on a
 * dark band counts as shown.
 */
const INK_CONTRAST = 48;
export function visible(box: Box, pixels: Uint8ClampedArray, width: number, height: number): boolean {
  const x0 = Math.max(0, Math.floor(box[0] * width));
  const x1 = Math.min(width, Math.ceil(box[2] * width));
  const y0 = Math.max(0, Math.floor(box[1] * height));
  const y1 = Math.min(height, Math.ceil(box[3] * height));
  if (x1 <= x0 || y1 <= y0) return false;
  const histogram = new Uint32Array(256);
  const shades: number[] = [];
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * width + x) * 4;
      // Transparent pixels are the page: white.
      const alpha = pixels[i + 3] / 255;
      const shade = Math.round((0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]) * alpha + 255 * (1 - alpha));
      histogram[shade] += 1;
      shades.push(shade);
    }
  }
  let background = 0;
  for (let v = 1; v < 256; v += 1) if (histogram[v] > histogram[background]) background = v;
  const ink = shades.filter((v) => Math.abs(v - background) >= INK_CONTRAST).length;
  return ink >= Math.max(3, shades.length * 0.005);
}

export interface PdfLimits {
  maxPages: number;
}

/** Parses a PDF. Throws IngestError for files we refuse; anything else it throws is a broken file. */
export async function readPdf(bytes: Uint8Array, limits: PdfLimits): Promise<IngestedPage[]> {
  let doc;
  try {
    doc = await getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      enableXfa: false,
      disableFontFace: true,
      useSystemFonts: false,
      stopAtErrors: false,
      standardFontDataUrl: `${join(PDFJS_DIR, 'standard_fonts')}/`,
      cMapUrl: `${join(PDFJS_DIR, 'cmaps')}/`,
      cMapPacked: true,
      verbosity: 0,
    }).promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === 'PasswordException') throw new IngestError('ENCRYPTED', 'This PDF is password-protected. Remove the password and upload it again.');
    throw new IngestError('UNREADABLE', 'This PDF could not be opened. It may be damaged.');
  }
  try {
    if (doc.numPages > limits.maxPages) {
      throw new IngestError('TOO_MANY_PAGES', `This document has ${doc.numPages} pages. The limit is ${limits.maxPages} per document.`);
    }
    const pages: IngestedPage[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const { items, width, height } = await pageItems(page);
      const lines = groupLines(items, n, width, height);

      const scale = RENDER_LONG_SIDE / Math.max(width, height);
      const viewport = page.getViewport({ scale });
      const factory = doc.canvasFactory as unknown as CanvasFactory;
      const target = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas: target.canvas, canvasContext: target.context, viewport } as unknown as Parameters<PDFPageProxy['render']>[0]).promise;
      const image = target.canvas.toBuffer('image/png');
      const pixels = target.context.getImageData(0, 0, target.canvas.width, target.canvas.height).data;
      const shown = lines.filter((l) => visible(l.box, pixels, target.canvas.width, target.canvas.height))
        .map((l, i) => ({ ...l, id: `p${n}.l${i + 1}` }));
      pages.push({
        number: n,
        textSource: shown.length ? 'text_layer' : 'none',
        lines: shown,
        hiddenLines: lines.length - shown.length,
        image,
        imageMime: 'image/png',
        imageWidth: target.canvas.width,
        imageHeight: target.canvas.height,
      });
      factory.destroy(target);
      page.cleanup();
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}
