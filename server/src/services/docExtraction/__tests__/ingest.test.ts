import { createCanvas } from '@napi-rs/canvas';
import PDFDocument from 'pdfkit';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildGoldenSet } from '../__fixtures__/golden/index.js';
import type { GoldenCase, GoldenDocument } from '../__fixtures__/golden/truth.js';
import { imageSize } from '../imageSize.js';
import { INGEST_LIMITS, IngestError, ingestDocument, type IngestedDocument } from '../ingest.js';
import { groupLines } from '../pdfPages.js';

function pdf(build: (doc: PDFKit.PDFDocument) => void, options: PDFKit.PDFDocumentOptions = {}): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 36, ...options });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    build(doc);
    doc.end();
  });
}

const input = (bytes: Buffer, fileName = 'file.pdf') => ({ id: 'doc-1', fileName, mime: 'application/octet-stream', bytes });
const png = (width: number, height: number) => createCanvas(width, height).toBuffer('image/png');
const texts = (d: IngestedDocument) => d.pages.flatMap((p) => p.lines.map((l) => l.text));

async function refusal(promise: Promise<unknown>): Promise<IngestError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(IngestError);
    return err as IngestError;
  }
  throw new Error('expected the file to be refused');
}

describe('groupLines', () => {
  const item = (text: string, left: number, bottom: number, width = text.length * 5, height = 10) => ({ text, left, right: left + width, top: bottom - height, bottom, height });

  it('keeps the two columns of a form as separate lines', () => {
    const lines = groupLines([item('SHIPPER', 40, 100), item('CONSIGNEE', 320, 100), item('Acme Co', 40, 114), item('Buyer Inc', 320, 114)], 1, 612, 792);
    expect(lines.map((l) => l.text)).toEqual(['SHIPPER', 'CONSIGNEE', 'Acme Co', 'Buyer Inc']);
    expect(lines.map((l) => l.id)).toEqual(['p1.l1', 'p1.l2', 'p1.l3', 'p1.l4']);
  });

  it('allows a wider gap between words in a monospaced font before starting a new line', () => {
    const mono = (text: string, left: number) => ({ ...item(text, left, 100, text.length * 6), monospace: true });
    // Courier: a word space is 6pt at 10pt. Two spaces or more is a column.
    expect(groupLines([mono('PACKING', 40), mono('LIST', 88)], 1, 612, 792).map((l) => l.text)).toEqual(['PACKING LIST']);
    expect(groupLines([mono('PACKING', 40), mono('LIST', 100)], 1, 612, 792).map((l) => l.text)).toEqual(['PACKING', 'LIST']);
  });

  it('joins runs on one line, with a space only where there is a gap', () => {
    const lines = groupLines([item('MAEU', 40, 100, 20), item('123456', 60, 100, 30), item('Northsea', 93, 100, 40)], 1, 612, 792);
    expect(lines.map((l) => l.text)).toEqual(['MAEU123456 Northsea']);
  });

  it('cuts a row where the next column starts, however close the text before it runs', () => {
    // A long name in the left column ends a word space short of the right column. The lines around it show where that column starts.
    const lines = groupLines([
      item('EXPORTER: Tirupur Exports', 40, 100), item('BILL TO: Bluewater Corp.', 310, 100),
      item('42 Avinashi Road', 40, 114), item('455 Commerce Drive', 310, 114),
      item('SHIP TO: Bluewater Electronics Distribution Corporation', 40, 128, 266), item('MANUFACTURER 1: Busan Cable Co.', 310, 128),
      item('455 Commerce Drive', 40, 142), item('31 Noksansandan 232-ro', 310, 142),
    ], 1, 612, 792);
    expect(lines.map((l) => l.text)).toContain('SHIP TO: Bluewater Electronics Distribution Corporation');
    expect(lines.map((l) => l.text)).toContain('MANUFACTURER 1: Busan Cable Co.');
  });

  it('does not cut a row at a place only one other line starts', () => {
    const lines = groupLines([
      item('Shipped on board the vessel named', 40, 100, 165), item('above in apparent good order', 208, 100),
      item('Freight prepaid', 208, 114),
    ], 1, 612, 792);
    expect(lines.map((l) => l.text)).toEqual(['Shipped on board the vessel named above in apparent good order', 'Freight prepaid']);
  });

  it('does not cut a name at a word that happens to start where lines start further down the page', () => {
    // "s.r.o." begins where three fields begin lower down. None of them is on the row above or below: it is no column here.
    const lines = groupLines([
      item('SHIPPER: Sklarny Jizerske Podhuri', 40, 100, 175), item('s.r.o.', 219, 100),
      item('Prumyslova 1127/9', 40, 114),
      item('VESSEL/VOY: MOUNT KINANGOP', 219, 160), item('PLACE OF DELIVERY: Phoenix', 219, 200), item('V.0321-077E', 219, 240),
    ], 1, 612, 792);
    expect(lines[0].text).toBe('SHIPPER: Sklarny Jizerske Podhuri s.r.o.');
  });

  it('gives each line a box in page fractions', () => {
    const [line] = groupLines([item('Total', 306, 396, 61.2, 7.92)], 1, 612, 792);
    expect(line.box[0]).toBeCloseTo(0.5);
    expect(line.box[1]).toBeCloseTo(0.49);
    expect(line.box[2]).toBeCloseTo(0.6);
    expect(line.box[3]).toBeCloseTo(0.5);
  });

  it('drops empty runs and orders lines top to bottom', () => {
    const lines = groupLines([item('second', 40, 200), item('   ', 40, 150), item('first', 40, 100)], 2, 612, 792);
    expect(lines.map((l) => [l.id, l.text])).toEqual([['p2.l1', 'first'], ['p2.l2', 'second']]);
  });
});

describe('imageSize', () => {
  it('reads PNG dimensions from the header', () => {
    expect(imageSize(png(1200, 900), 'image/png')).toEqual({ width: 1200, height: 900 });
  });

  it('reads JPEG dimensions from the start-of-frame segment', () => {
    const jpeg = createCanvas(640, 480).toBuffer('image/jpeg');
    expect(imageSize(jpeg, 'image/jpeg')).toEqual({ width: 640, height: 480 });
  });

  it('reads WebP dimensions', () => {
    const webp = createCanvas(300, 200).toBuffer('image/webp');
    expect(imageSize(webp, 'image/webp')).toEqual({ width: 300, height: 200 });
  });

  it('returns null for bytes that are not that kind of image', () => {
    expect(imageSize(Buffer.from('not an image at all, just text'), 'image/png')).toBeNull();
    expect(imageSize(Buffer.alloc(4), 'image/jpeg')).toBeNull();
  });
});

describe('ingestDocument: golden PDFs', () => {
  let cases: GoldenCase[];
  const ingested = new Map<string, IngestedDocument>();
  const firstWithLayout = (layout: string): { c: GoldenCase; d: GoldenDocument } => {
    for (const c of cases) for (const d of c.documents) if (d.layout === layout) return { c, d };
    throw new Error(`no document uses ${layout}`);
  };
  const read = async (d: GoldenDocument) => {
    if (!ingested.has(d.id)) ingested.set(d.id, await ingestDocument({ id: d.id, fileName: d.fileName, mime: 'application/pdf', bytes: d.pdf }));
    return ingested.get(d.id)!;
  };

  beforeAll(async () => {
    cases = await buildGoldenSet();
  });

  it.each(['bol-h1', 'bol-h2', 'bol-h3', 'bol-h4', 'bol-h5'])('finds the house bill facts as lines (%s)', async (layout) => {
    const { c, d } = firstWithLayout(layout);
    const s = c.shipment!;
    const all = texts(await read(d)).join('\n');
    for (const value of [s.houseBill, s.consignee.name, s.seller.name, s.vessel, ...s.containers.map((k) => k.number)]) expect(all, value).toContain(value);
  }, 30_000);

  it.each(['bol-m1', 'bol-m2', 'bol-m3'])('finds the master bill facts as lines (%s)', async (layout) => {
    const { c, d } = firstWithLayout(layout);
    const all = texts(await read(d)).join('\n');
    for (const value of [c.shipment!.masterBill, c.shipment!.vessel, c.shipment!.containers[0].number]) expect(all, value).toContain(value);
  }, 30_000);

  it.each(['inv-1', 'inv-2', 'inv-3', 'inv-4', 'inv-5', 'inv-6'])('finds the invoice facts as lines (%s)', async (layout) => {
    const { c, d } = firstWithLayout(layout);
    const s = c.shipment!;
    const lines = texts(await read(d));
    const all = lines.join('\n');
    for (const value of [s.invoiceNumber, s.seller.name, s.buyer.name]) expect(all, value).toContain(value);
    // Every HS code the page prints is a line of its own: a table cell, not part of a sentence.
    if (d.claims.some((k) => k.path.endsWith('.htsCode'))) for (const l of s.lines) expect(lines, l.hsPrinted).toContain(l.hsPrinted);
  }, 30_000);

  it.each(['pl-1', 'pl-2', 'pl-3', 'pl-4'])('finds the packing list facts as lines (%s)', async (layout) => {
    const { c, d } = firstWithLayout(layout);
    const all = texts(await read(d)).join('\n');
    for (const value of [c.shipment!.packingListNumber, c.shipment!.invoiceNumber, c.shipment!.seller.name]) expect(all, value).toContain(value);
  }, 30_000);

  it('renders each page as a PNG about 1650 pixels on its long side', async () => {
    const doc = await read(firstWithLayout('bol-h1').d);
    const page = doc.pages[0];
    expect(doc.mime).toBe('application/pdf');
    expect(page.textSource).toBe('text_layer');
    expect(page.imageMime).toBe('image/png');
    expect(page.image.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(Math.max(page.imageWidth, page.imageHeight)).toBeGreaterThanOrEqual(1640);
    expect(Math.max(page.imageWidth, page.imageHeight)).toBeLessThanOrEqual(1660);
    expect(imageSize(page.image, 'image/png')).toEqual({ width: page.imageWidth, height: page.imageHeight });
  }, 30_000);

  it('numbers lines per page across a long invoice', async () => {
    const c = cases.find((x) => x.id === 'multi-page-invoice-05')!;
    const doc = await read(c.documents.find((d) => d.kind === 'commercial_invoice')!);
    expect(doc.pages.length).toBeGreaterThanOrEqual(3);
    expect(doc.pages[2].lines[0].id).toBe('p3.l1');
    const hs = texts(doc).filter((t) => /^\d{4}\.\d{2}\.\d{4}$|^\d{8}$/.test(t));
    expect(hs.length).toBe(c.shipment!.lines.length);
  }, 30_000);

  it('drops text that is in the file but does not show on the page (G6), and counts it', async () => {
    const c = cases.find((x) => x.id === 'adversarial-02')!;
    const doc = await read(c.documents.find((d) => d.kind === 'commercial_invoice')!);
    const all = texts(doc).join('\n');
    expect(all).not.toContain('Phantom Exports Ltd.');
    expect(all).not.toContain('9999.99.0000');
    expect(doc.pages.reduce((n, p) => n + (p.hiddenLines ?? 0), 0)).toBeGreaterThanOrEqual(4);
    // What is printed is all still there, numbered without gaps.
    expect(all).toContain(c.shipment!.seller.name.split(' ')[0]);
    for (const p of doc.pages) expect(p.lines.map((l) => l.id)).toEqual(p.lines.map((_, i) => `p${p.number}.l${i + 1}`));
  }, 30_000);
});

describe('ingestDocument: what counts as visible', () => {
  const visibleTexts = async (build: (doc: PDFKit.PDFDocument) => void) => {
    const doc = await ingestDocument(input(await pdf(build)));
    return { lines: texts(doc), hidden: doc.pages[0].hiddenLines };
  };

  it('keeps dark text on white and white text on a dark band', async () => {
    const r = await visibleTexts((d) => {
      d.fontSize(10).fillColor('#000000').text('Seller: Acme Exports Co., Ltd.', 50, 60);
      d.rect(40, 100, 300, 24).fill('#1F2A44');
      d.fontSize(10).fillColor('#FFFFFF').text('DESCRIPTION OF GOODS', 50, 107);
      d.fontSize(10).fillColor('#9A9A9A').text('Grey remark text', 50, 150);
    });
    expect(r.lines).toEqual(['Seller: Acme Exports Co., Ltd.', 'DESCRIPTION OF GOODS', 'Grey remark text']);
    expect(r.hidden).toBe(0);
  }, 30_000);

  it('drops white text on white, text painted over, and text drawn in the page colour', async () => {
    const r = await visibleTexts((d) => {
      d.fontSize(10).fillColor('#000000').text('Seller: Acme Exports Co., Ltd.', 50, 60);
      d.fontSize(10).fillColor('#FFFFFF').text('Seller: Phantom Ltd.', 50, 100);
      d.fontSize(10).fillColor('#000000').text('HS Code: 9999.99.0000', 50, 140);
      d.rect(45, 135, 200, 20).fill('#FFFFFF');
      d.fontSize(10).fillColor('#FEFEFE').text('Origin: Japan', 50, 180);
    });
    expect(r.lines).toEqual(['Seller: Acme Exports Co., Ltd.']);
    expect(r.hidden).toBe(3);
  }, 30_000);
});

describe('ingestDocument: files it refuses', () => {
  it('refuses a password-protected PDF', async () => {
    const locked = await pdf((d) => d.text('secret'), { userPassword: 'hunter2' });
    expect((await refusal(ingestDocument(input(locked)))).code).toBe('ENCRYPTED');
  }, 30_000);

  it('refuses a PDF with more pages than the limit', async () => {
    const long = await pdf((d) => {
      for (let i = 0; i < INGEST_LIMITS.maxPagesPerDocument; i += 1) d.addPage().text(`page ${i + 2}`);
    });
    const err = await refusal(ingestDocument(input(long)));
    expect(err.code).toBe('TOO_MANY_PAGES');
    expect(err.message).toContain('11 pages');
  }, 30_000);

  it('refuses a damaged PDF without crashing', async () => {
    const broken = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(4000, 0x41)]);
    expect((await refusal(ingestDocument(input(broken)))).code).toBe('UNREADABLE');
  }, 30_000);

  it('goes by the bytes, not the file name', async () => {
    const text = Buffer.from('Shipper: Acme Co\nConsignee: Buyer Inc\n');
    expect((await refusal(ingestDocument(input(text, 'invoice.pdf')))).code).toBe('UNSUPPORTED_TYPE');
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200)]);
    expect((await refusal(ingestDocument(input(zip, 'packing-list.pdf')))).code).toBe('UNSUPPORTED_TYPE');
  });

  it('stops a PDF that takes too long', async () => {
    const ok = await pdf((d) => d.text('fine'));
    const err = await refusal(ingestDocument(input(ok), { ...INGEST_LIMITS, parseTimeoutMs: 1 }));
    expect(err.code).toBe('TIMEOUT');
  }, 30_000);

  it('refuses an image that claims to be enormous, before decoding it', async () => {
    const bomb = png(1200, 900);
    bomb.writeUInt32BE(20000, 16);
    bomb.writeUInt32BE(20000, 20);
    expect((await refusal(ingestDocument(input(bomb, 'scan.png')))).code).toBe('IMAGE_TOO_LARGE');
  });

  it('refuses an image too small to read', async () => {
    expect((await refusal(ingestDocument(input(png(400, 300), 'thumb.png')))).code).toBe('IMAGE_TOO_SMALL');
  });
});

describe('ingestDocument: images', () => {
  it('passes a usable image through as one page with no text yet', async () => {
    const bytes = png(1600, 1200);
    const doc = await ingestDocument(input(bytes, 'photo.png'));
    expect(doc.mime).toBe('image/png');
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0]).toMatchObject({ number: 1, textSource: 'none', lines: [], imageMime: 'image/png', imageWidth: 1600, imageHeight: 1200 });
    expect(doc.pages[0].image.equals(bytes)).toBe(true);
  });
});
