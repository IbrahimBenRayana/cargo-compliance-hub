/**
 * OCR for scans and photos: the Azure Read client and what its lines become.
 * No network: the service is a fake that answers in the shape of the REST API
 * (2024-11-30): 202 with Operation-Location, then the analyze result.
 */
import { describe, expect, it, vi } from 'vitest';
import type { IngestedDocument } from '../ingest.js';
import { azureRead, linesFromAnalyzeResult, OcrUnavailable, ocrPages, polygonBox, straighten, type Ocr } from '../ocr.js';

const result = (lines: Array<[string, number[]]>, width = 1275, height = 1650) => ({
  status: 'succeeded',
  analyzeResult: { pages: [{ pageNumber: 1, width, height, unit: 'pixel', angle: 0.4, lines: lines.map(([content, polygon]) => ({ content, polygon })) }] },
});
const json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(body), { status: init.status ?? 200, headers: init.headers });
const accepted = () => new Response(null, { status: 202, headers: { 'Operation-Location': 'https://ocr.example/results/1' } });

describe('polygonBox', () => {
  it('turns Azure\'s four corners into a box in page fractions, even when the page is skewed', () => {
    expect(polygonBox([127.5, 165, 637.5, 167, 637, 181.5, 127, 180], 1275, 1650)).toEqual([0.0996078431372549, 0.1, 0.5, 0.11]);
  });
  it('refuses a polygon it cannot use', () => {
    expect(polygonBox([1, 2, 3], 100, 100)).toBeNull();
    expect(polygonBox([0, 0, 1, 0, 1, 1, 0, 1], 0, 100)).toBeNull();
  });
});

describe('linesFromAnalyzeResult', () => {
  it('keeps each line with its text tidied and its box', () => {
    const lines = linesFromAnalyzeResult(result([['SHIPPER:  Acme Co', [100, 100, 400, 100, 400, 120, 100, 120]], ['', [0, 0, 1, 0, 1, 1, 0, 1]]]));
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('SHIPPER: Acme Co');
  });
  it('returns nothing for a reply without pages', () => {
    expect(linesFromAnalyzeResult({ status: 'succeeded' })).toEqual([]);
  });
});

describe('a page photographed askew', () => {
  // Two cells of one table row, at the left and right of a 1000 x 1000 page turned 3 degrees clockwise.
  const turn = (x: number, y: number, deg: number): [number, number] => {
    const t = (deg * Math.PI) / 180;
    const dx = x - 500;
    const dy = y - 500;
    return [500 + dx * Math.cos(t) - dy * Math.sin(t), 500 + dx * Math.sin(t) + dy * Math.cos(t)];
  };
  const cell = (x0: number, x1: number, y0: number, y1: number, deg: number) =>
    [turn(x0, y0, deg), turn(x1, y0, deg), turn(x1, y1, deg), turn(x0, y1, deg)].flat();

  it('puts the cells of one row back on one baseline', () => {
    const left = cell(80, 200, 400, 412, 3);
    const right = cell(800, 920, 400, 412, 3);
    // Askew, the right cell sits about 37 units lower than the left one: three line heights.
    expect(right[1] - left[1]).toBeGreaterThan(30);
    const lines = linesFromAnalyzeResult({
      analyzeResult: { pages: [{ pageNumber: 1, width: 1000, height: 1000, unit: 'pixel', angle: 3, lines: [{ content: 'Qty', polygon: left }, { content: '120', polygon: right }] }] },
    });
    expect(Math.abs(lines[0].box[1] - lines[1].box[1])).toBeLessThan(0.002);
    expect(lines[0].box[1]).toBeCloseTo(0.4, 2);
  });

  it('leaves a straight page alone', () => {
    const polygon = [1, 2, 3, 2, 3, 4, 1, 4];
    expect(straighten(polygon, 0, 100, 100)).toBe(polygon);
  });
});

describe('azureRead', () => {
  it('sends the page as base64 with the key, polls until it is read, and returns its lines', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(accepted())
      .mockResolvedValueOnce(json({ status: 'running' }))
      .mockResolvedValueOnce(json(result([['B/L NO.: TOC17336569', [100, 100, 400, 100, 400, 120, 100, 120]]])));
    const ocr = azureRead('https://ocr.example/', 'secret-key', fetchImpl as unknown as typeof fetch, 1);
    const lines = await ocr(Buffer.from('page'), 'image/png', { documentId: 'd', number: 1 });
    expect(lines.map((l) => l.text)).toEqual(['B/L NO.: TOC17336569']);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://ocr.example/documentintelligence/documentModels/prebuilt-read:analyze?_overload=analyzeDocument&api-version=2024-11-30');
    expect(init.headers['Ocp-Apim-Subscription-Key']).toBe('secret-key');
    expect(JSON.parse(init.body)).toEqual({ base64Source: Buffer.from('page').toString('base64') });
    expect(fetchImpl.mock.calls[1][0]).toBe('https://ocr.example/results/1');
  });

  it('says the service is unavailable when it refuses, fails, or cannot be reached', async () => {
    const refuse = vi.fn().mockResolvedValue(json({ error: { code: 'InvalidRequest' } }, { status: 400 }));
    await expect(azureRead('https://x', 'k', refuse as unknown as typeof fetch, 1)(Buffer.from('p'), 'image/png', { documentId: 'd', number: 1 })).rejects.toBeInstanceOf(OcrUnavailable);
    const fail = vi.fn().mockResolvedValueOnce(accepted()).mockResolvedValueOnce(json({ status: 'failed' }));
    await expect(azureRead('https://x', 'k', fail as unknown as typeof fetch, 1)(Buffer.from('p'), 'image/png', { documentId: 'd', number: 1 })).rejects.toBeInstanceOf(OcrUnavailable);
    const down = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(azureRead('https://x', 'k', down as unknown as typeof fetch, 1)(Buffer.from('p'), 'image/png', { documentId: 'd', number: 1 })).rejects.toBeInstanceOf(OcrUnavailable);
  });
});

describe('ocrPages', () => {
  const page = (number: number, textSource: 'text_layer' | 'none') => ({
    number, textSource, lines: textSource === 'none' ? [] : [{ id: `p${number}.l1`, text: 'Printed', box: [0.1, 0.1, 0.2, 0.11] as [number, number, number, number] }],
    image: Buffer.from(`page ${number}`), imageMime: 'image/png' as const, imageWidth: 1275, imageHeight: 1650,
  });
  const doc: IngestedDocument = { id: 'd', fileName: 'scan.pdf', mime: 'application/pdf', pages: [page(1, 'text_layer'), page(2, 'none')] };

  it('reads only the pages that have no text, and numbers their lines top to bottom, left to right', async () => {
    const ocr: Ocr = vi.fn(async () => [
      { text: 'CONSIGNEE', box: [0.51, 0.1, 0.6, 0.11] as [number, number, number, number] },
      { text: 'Buyer Imports Inc.', box: [0.51, 0.115, 0.7, 0.126] as [number, number, number, number] },
      { text: 'SHIPPER', box: [0.07, 0.101, 0.15, 0.111] as [number, number, number, number] },
    ]);
    const out = await ocrPages(doc, ocr);
    expect(ocr).toHaveBeenCalledTimes(1);
    expect(out.pagesRead).toBe(1);
    expect(out.doc.pages[0]).toBe(doc.pages[0]);
    expect(out.doc.pages[1].textSource).toBe('ocr');
    expect(out.doc.pages[1].lines.map((l) => [l.id, l.text])).toEqual([['p2.l1', 'SHIPPER'], ['p2.l2', 'CONSIGNEE'], ['p2.l3', 'Buyer Imports Inc.']]);
  });
});
