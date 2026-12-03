/**
 * Document extraction: OCR for pages with no text layer (scans and photos).
 *
 * One interface, one provider: Azure AI Document Intelligence, Read model,
 * REST API 2024-11-30 (decision 1 in the spec). The page image is sent, the
 * service is polled until it has read it, and its lines come back with their
 * positions. Those become the page's numbered lines, exactly as a PDF's text
 * layer does, so everything after ingest works the same on a scan.
 *
 * Only page images are sent: never the file name, never anything else.
 */
import { env } from '../../config/env.js';
import type { IngestedDocument } from './ingest.js';
import type { IngestedPage, PageLine } from './ingestTypes.js';
import type { Box } from './types.js';

export interface OcrLine {
  text: string;
  /** In page fractions. */
  box: Box;
}

/** Reads one page image. Throws OcrUnavailable when the service cannot be reached or refuses. */
export type Ocr = (image: Buffer, mime: IngestedPage['imageMime']) => Promise<OcrLine[]>;

export class OcrUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrUnavailable';
  }
}

const API_VERSION = '2024-11-30';
const POLL_TIMEOUT_MS = 45_000;

interface AzurePage {
  pageNumber: number;
  width: number;
  height: number;
  unit: string;
  lines?: Array<{ content: string; polygon?: number[] }>;
}

/** Azure's flat polygon [x1, y1, …, x4, y4], in the page's own units, as a box in page fractions. */
export function polygonBox(polygon: number[], width: number, height: number): Box | null {
  if (polygon.length < 8 || width <= 0 || height <= 0) return null;
  const xs = polygon.filter((_, i) => i % 2 === 0);
  const ys = polygon.filter((_, i) => i % 2 === 1);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [clamp(Math.min(...xs) / width), clamp(Math.min(...ys) / height), clamp(Math.max(...xs) / width), clamp(Math.max(...ys) / height)];
}

/** The lines of Azure's first page, in page fractions. */
export function linesFromAnalyzeResult(result: unknown): OcrLine[] {
  const page = (result as { analyzeResult?: { pages?: AzurePage[] } })?.analyzeResult?.pages?.[0];
  if (!page) return [];
  const out: OcrLine[] = [];
  for (const line of page.lines ?? []) {
    const text = line.content?.replace(/\s+/g, ' ').trim();
    const box = line.polygon ? polygonBox(line.polygon, page.width, page.height) : null;
    if (text && box) out.push({ text, box });
  }
  return out;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Azure Read over REST. `fetchImpl` is for tests. */
export function azureRead(endpoint: string, key: string, fetchImpl: typeof fetch = fetch, pollEveryMs = 1000): Ocr {
  const base = endpoint.replace(/\/+$/, '');
  return async (image) => {
    let started: Response;
    try {
      started = await fetchImpl(`${base}/documentintelligence/documentModels/prebuilt-read:analyze?_overload=analyzeDocument&api-version=${API_VERSION}`, {
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64Source: image.toString('base64') }),
      });
    } catch {
      throw new OcrUnavailable('The OCR service could not be reached.');
    }
    const poll = started.headers.get('operation-location');
    if (started.status !== 202 || !poll) throw new OcrUnavailable(`The OCR service refused the page (HTTP ${started.status}).`);

    const deadline = Date.now() + POLL_TIMEOUT_MS;
    let wait = Number(started.headers.get('retry-after')) * 1000 || pollEveryMs;
    for (;;) {
      if (Date.now() + wait > deadline) throw new OcrUnavailable('The OCR service took too long.');
      await sleep(wait);
      let res: Response;
      try {
        res = await fetchImpl(poll, { headers: { 'Ocp-Apim-Subscription-Key': key } });
      } catch {
        throw new OcrUnavailable('The OCR service could not be reached.');
      }
      if (!res.ok) throw new OcrUnavailable(`The OCR service failed (HTTP ${res.status}).`);
      const body = (await res.json()) as { status?: string };
      if (body.status === 'succeeded') return linesFromAnalyzeResult(body);
      if (body.status !== 'notStarted' && body.status !== 'running') throw new OcrUnavailable(`The OCR service did not read the page (${body.status ?? 'no status'}).`);
      wait = Number(res.headers.get('retry-after')) * 1000 || pollEveryMs;
    }
  };
}

/** The configured OCR, or null when none is set up. */
export function configuredOcr(): Ocr | null {
  return env.DOC_OCR_ENDPOINT && env.DOC_OCR_KEY ? azureRead(env.DOC_OCR_ENDPOINT, env.DOC_OCR_KEY) : null;
}

/** Same row: tops within most of a line's height. Lines are numbered top to bottom, left to right, as the text layer's are. */
function inReadingOrder(lines: OcrLine[]): OcrLine[] {
  const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1]);
  const rows: OcrLine[][] = [];
  for (const line of sorted) {
    const row = rows[rows.length - 1];
    const h = line.box[3] - line.box[1];
    if (row && Math.abs(row[0].box[1] - line.box[1]) <= h * 0.5) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box[0] - b.box[0]));
}

/** Fills in the lines of every page that has none, from OCR. Pages with a text layer are left as they are. */
export async function ocrPages(doc: IngestedDocument, ocr: Ocr): Promise<{ doc: IngestedDocument; pagesRead: number }> {
  let pagesRead = 0;
  const pages = await Promise.all(doc.pages.map(async (page): Promise<IngestedPage> => {
    if (page.textSource !== 'none') return page;
    const found = inReadingOrder(await ocr(page.image, page.imageMime));
    pagesRead += 1;
    const lines: PageLine[] = found.map((l, i) => ({ id: `p${page.number}.l${i + 1}`, text: l.text, box: l.box }));
    return { ...page, textSource: 'ocr', lines };
  }));
  return { doc: { ...doc, pages }, pagesRead };
}
