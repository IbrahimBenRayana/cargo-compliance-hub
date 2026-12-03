/**
 * Scan and photo renderings of the golden set: real image-only files, seeded,
 * and with every printed line still where the transform says it is.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { buildGoldenSet } from '../__fixtures__/golden/index.js';
import { degradeDocument, type DegradedFile } from '../__fixtures__/golden/degrade.js';
import type { GoldenCase } from '../__fixtures__/golden/truth.js';
import { inputsFor } from '../evalCli.js';
import { ingestDocument } from '../ingest.js';
import { visible } from '../pdfPages.js';

let scan: GoldenCase;
let photo: GoldenCase;
beforeAll(async () => {
  const all = await buildGoldenSet();
  scan = all.find((c) => c.quality === 'scan')!;
  photo = all.find((c) => c.quality === 'photo')!;
}, 60_000);

const pixels = async (image: Buffer) => {
  const img = await loadImage(image);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return { data: ctx.getImageData(0, 0, img.width, img.height).data, width: img.width, height: img.height };
};

describe('scan renderings', () => {
  let files: DegradedFile[];
  beforeAll(async () => {
    const d = scan.documents[0];
    files = await degradeDocument(d.pdf, d.fileName, 'scan', 101);
  }, 60_000);

  it('is one PDF with no text layer, at scanner resolution', async () => {
    expect(files).toHaveLength(1);
    expect(files[0].mime).toBe('application/pdf');
    const doc = await ingestDocument({ id: 's', fileName: files[0].fileName, mime: 'application/pdf', bytes: files[0].bytes });
    expect(doc.pages.every((p) => p.textSource === 'none' && p.lines.length === 0)).toBe(true);
    expect(Math.max(files[0].pages[0].width, files[0].pages[0].height)).toBeGreaterThanOrEqual(1650);
  }, 60_000);

  it('keeps every printed line where the transform puts it', async () => {
    const page = files[0].pages[0];
    const { data, width, height } = await pixels(page.image);
    const lost = page.cleanLines.filter((l) => !visible(page.place(l.box), data, width, height)).map((l) => l.text);
    expect(page.cleanLines.length).toBeGreaterThan(10);
    expect(lost).toEqual([]);
  }, 60_000);

  it('is the same file every time from the same seed', async () => {
    const d = scan.documents[0];
    const again = await degradeDocument(d.pdf, d.fileName, 'scan', 101);
    expect(again[0].pages[0].image.equals(files[0].pages[0].image)).toBe(true);
  }, 60_000);
});

describe('photo renderings', () => {
  it('is a JPEG per page that ingest accepts as an image, with the text still in place', async () => {
    const d = photo.documents[0];
    const files = await degradeDocument(d.pdf, d.fileName, 'photo', 202);
    expect(files.every((f) => f.mime === 'image/jpeg')).toBe(true);
    const doc = await ingestDocument({ id: 'p', fileName: files[0].fileName, mime: 'image/jpeg', bytes: files[0].bytes });
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].textSource).toBe('none');
    const page = files[0].pages[0];
    const { data, width, height } = await pixels(page.image);
    const lost = page.cleanLines.filter((l) => !visible(page.place(l.box), data, width, height)).map((l) => l.text);
    expect(lost).toEqual([]);
  }, 60_000);
});

describe('what the evaluation uploads', () => {
  it('uploads a scan case as scanned PDFs and a photo case as photos, and a digital case as it is', async () => {
    const scanned = await inputsFor(scan, true);
    expect(scanned.map((f) => f.mime)).toEqual(scan.documents.map(() => 'application/pdf'));
    expect(scanned.every((f) => f.fileName.endsWith('-scan.pdf'))).toBe(true);
    const photos = await inputsFor(photo, true);
    expect(photos.every((f) => f.mime === 'image/jpeg')).toBe(true);
    const clean = await inputsFor(scan, false);
    expect(clean.map((f) => f.bytes)).toEqual(scan.documents.map((d) => d.pdf));
  }, 120_000);
});
