/**
 * Golden set: scan and photo renderings (PR 6). Each page of a document's
 * clean PDF is rendered, then degraded the way a scanner or a phone camera
 * degrades it, from a fixed seed:
 *
 *   scan   grey, slightly rotated, a little blurred, speckled, at 150 to 200
 *          dpi, wrapped in a PDF that has no text layer;
 *   photo  rotated more, sheared as if shot at an angle, uneven light, on a
 *          darker surface, saved as a JPEG (one per page).
 *
 * The transform is kept, so where any printed text ended up on the degraded
 * page is known: `place` maps a box on the clean page to the degraded one.
 * That is what lets a test check OCR wiring without an OCR service.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import PDFDocument from 'pdfkit';
import { readPdf } from '../../pdfPages.js';
import type { Box } from '../../types.js';
import { rng } from './pools.js';

export type Degradation = 'scan' | 'photo';

export interface DegradedPage {
  image: Buffer;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  /** Clean-page box (fractions) to degraded-page box (fractions). */
  place: (box: Box) => Box;
  /** Clean-page box (fractions) to its four corners on the degraded page, in its pixels, clockwise from top left. */
  corners: (box: Box) => number[];
  /** Degrees, clockwise: how far the page was turned. */
  angle: number;
  /** The clean page's text lines, for tests. */
  cleanLines: Array<{ text: string; box: Box }>;
}

export interface DegradedFile {
  bytes: Buffer;
  mime: 'application/pdf' | 'image/jpeg';
  fileName: string;
  pages: DegradedPage[];
}

/** One clean page, degraded. `seed` fixes every random choice. */
async function degradePage(png: Buffer, kind: Degradation, seed: number): Promise<Omit<DegradedPage, 'cleanLines'>> {
  const r = rng(seed).next;
  const between = (a: number, b: number) => a + r() * (b - a);
  const source = await loadImage(png);
  // Scans at 150 to 200 dpi of a Letter page; photos from a 12 MP phone, cropped to the page and a margin.
  const longSide = kind === 'scan' ? Math.round(11 * between(150, 200)) : Math.round(between(2400, 3000));
  const scale = longSide / Math.max(source.width, source.height);
  const pageW = source.width * scale;
  const pageH = source.height * scale;
  const margin = kind === 'photo' ? Math.round(longSide * 0.06) : 0;
  const width = Math.round(pageW + margin * 2);
  const height = Math.round(pageH + margin * 2);
  const angle = (kind === 'scan' ? between(-1.2, 1.2) : between(-3.5, 3.5)) * (Math.PI / 180);
  const shear = kind === 'photo' ? between(-0.04, 0.04) : 0;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = kind === 'photo' ? '#5b5348' : '#ffffff';
  ctx.fillRect(0, 0, width, height);
  // Page centre stays put; the page turns about it and, in a photo, leans.
  const cx = width / 2;
  const cy = height / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // x' = a x + c y + e ; y' = b x + d y + f  (canvas order a, b, c, d, e, f), applied to clean-page pixels.
  const a = scale * cos;
  const b = scale * sin;
  const c = scale * (shear * cos - sin);
  const d = scale * (shear * sin + cos);
  const e = cx - (a * source.width / 2 + c * source.height / 2);
  const f = cy - (b * source.width / 2 + d * source.height / 2);
  // A soft blur: draw small, then draw that big.
  const soft = createCanvas(Math.round(source.width * 0.82), Math.round(source.height * 0.82));
  soft.getContext('2d').drawImage(source, 0, 0, soft.width, soft.height);
  ctx.setTransform(a / 0.82, b / 0.82, c / 0.82, d / 0.82, e, f);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(soft, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const pixels = ctx.getImageData(0, 0, width, height);
  const px = pixels.data;
  const shadowFrom = between(0, 1);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      let v = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (kind === 'scan') {
        // Grey paper, toner speckle.
        v = v * 0.93 + 4;
        const n = r();
        if (n < 0.0015) v = 40;
        else if (n > 0.9985) v = 255;
        px[i] = px[i + 1] = px[i + 2] = v;
      } else {
        // Light falls off across the page, like a hand's shadow.
        const t = (x / width + y / height) / 2;
        const light = 1 - 0.28 * Math.max(0, 1 - Math.abs(t - shadowFrom) * 2.2);
        px[i] = Math.min(255, px[i] * light * 1.02);
        px[i + 1] = Math.min(255, px[i + 1] * light);
        px[i + 2] = Math.min(255, px[i + 2] * light * 0.94);
      }
    }
  }
  ctx.putImageData(pixels, 0, 0);

  const corners = (box: Box): number[] => [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].flatMap(([fx, fy]) => {
    const x = fx * source.width;
    const y = fy * source.height;
    return [a * x + c * y + e, b * x + d * y + f];
  });
  const place = (box: Box): Box => {
    const pts = corners(box);
    const xs = pts.filter((_, i) => i % 2 === 0).map((v) => v / width);
    const ys = pts.filter((_, i) => i % 2 === 1).map((v) => v / height);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const mime = kind === 'scan' ? 'image/png' : 'image/jpeg';
  const image = kind === 'scan' ? canvas.toBuffer('image/png') : canvas.toBuffer('image/jpeg', 82);
  return { image, mime, width, height, place, corners, angle: (angle * 180) / Math.PI };
}

/** A clean PDF as a scan (one image-only PDF) or as photos (one JPEG per page). */
export async function degradeDocument(pdf: Buffer, fileName: string, kind: Degradation, seed: number): Promise<DegradedFile[]> {
  const clean = await readPdf(new Uint8Array(pdf), { maxPages: 10 });
  const pages: DegradedPage[] = [];
  for (const [n, page] of clean.entries()) {
    const done = await degradePage(page.image, kind, seed * 31 + n);
    pages.push({ ...done, cleanLines: page.lines.map((l) => ({ text: l.text, box: l.box })) });
  }
  if (kind === 'photo') {
    return pages.map((p, n) => ({ bytes: p.image, mime: 'image/jpeg' as const, fileName: fileName.replace(/\.pdf$/, pages.length > 1 ? `-p${n + 1}.jpg` : '.jpg'), pages: [p] }));
  }
  const bytes = await new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument({ autoFirstPage: false, info: { Producer: 'scanner', Creator: 'scanner' } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    for (const p of pages) {
      // The page is the image at its scan resolution: Letter-sized, no text.
      const w = 612;
      const h = (612 * p.height) / p.width;
      doc.addPage({ size: [w, h], margin: 0 });
      doc.image(p.image, 0, 0, { width: w, height: h });
    }
    doc.end();
  });
  return [{ bytes, mime: 'application/pdf', fileName: fileName.replace(/\.pdf$/, '-scan.pdf'), pages }];
}

/**
 * A stand-in for the OCR service that reads perfectly: each degraded page's printed lines where the
 * transform put them, as Azure would return them (turned with the page, and the page's angle). It
 * measures everything after OCR (straightening, row reading on a turned page, the gates) and nothing
 * about OCR itself. Its numbers are never a scan measurement.
 */
export function perfectOcrReply(page: DegradedPage): unknown {
  return {
    status: 'succeeded',
    analyzeResult: { pages: [{
      pageNumber: 1, width: page.width, height: page.height, unit: 'pixel', angle: page.angle,
      lines: page.cleanLines.map((l) => ({ content: l.text, polygon: page.corners(l.box) })),
    }] },
  };
}
