/**
 * Known FDA product codes (FDA PGA spec, task 10): read from FDA's refusal
 * CSV and Import Alert pages, merged into one table, searched for the picker.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KnownCodeFileError, normalizeProductCode, pageText, parseCsv, parseFdaDate, readImportAlertPage, readRefusalCsv } from '../knownCodes.js';
import { loadKnownCodes, searchProductCodes } from '../knownCodeStore.js';
import { parseArgs } from '../loadCli.js';

// Shaped like the Data Dashboard export: the API's field names, extra firm
// columns we never read, quoted descriptions with commas.
const REFUSALS = [
  'FEINumber,FirmName,CountryCode,IndustryCode,ProductCode,ProductCodeDescription,RefusalDate,RefusalCharges',
  '3001234567,"ACME FOODS, LTD",IN,02,02D--02,"Rice, Plain (White or Polished) Processed (Packaged)",08/31/2022,PESTICIDE',
  '3001234568,OTHER CO,IN,02,02D--02,"Rice, Plain (White or Polished) Processed (Packaged)",01/15/2024,PESTICIDE',
  '3001234569,COSMETICS SA,FR,53,53A--01,"Lipstick, with or without color",2025-03-02,COLOR',
  '3001234570,BAD ROW,CN,16,16X,"Not a full code",2025-03-02,FILTHY',
].join('\r\n');

const ALERT_HTML = `<html><body>
<p><strong>Published Date:</strong> 12/14/2026</p>
<h4>INDIA</h4>
<div><i>02 D - - 02</i> Rice, Plain (White or Polished) Processed (Packaged) </div>
<p>Date Published: 08/31/2022</p><p>Desc: Basmati Rice</p><p>Problems: TEBUCONAZOLE;</p>
<div><i>21 H - H 05</i> Dates, Dried or Paste, Ntrl/Artfcl Dried</div>
<div>24 N - - 25 Spinach (Microgreen) &amp; Greens</div>
<p>Date Published : 08/31/2022</p>
</body></html>`;

describe('reading FDA files', () => {
  it('normalises codes FDA writes with spaces, and refuses broken ones', () => {
    expect(normalizeProductCode(' 02 D - - 02 ')).toBe('02D--02');
    expect(normalizeProductCode('53a--01')).toBe('53A--01');
    expect(normalizeProductCode('16X')).toBeUndefined();
    expect(normalizeProductCode('AB1--01')).toBeUndefined();
  });

  it('parses quoted CSV fields with commas, quotes and line breaks', () => {
    expect(parseCsv('﻿a,"b, c","say ""hi""","two\nlines"\r\n\r\nx,y\n')).toEqual([['a', 'b, c', 'say "hi"', 'two\nlines'], ['x', 'y']]);
  });

  it('reads both date forms FDA uses', () => {
    expect(parseFdaDate('08/31/2022')?.toISOString()).toBe('2022-08-31T00:00:00.000Z');
    expect(parseFdaDate('2025-03-02T00:00:00')?.toISOString()).toBe('2025-03-02T00:00:00.000Z');
    expect(parseFdaDate('soon')).toBeUndefined();
  });

  it('keeps one entry per code from the refusals CSV, with FDA wording and the seen range', () => {
    const r = readRefusalCsv(REFUSALS);
    expect(r).toMatchObject({ rows: 4, skipped: 1 });
    expect(r.codes).toEqual([
      { code: '02D--02', industry: '02', description: 'Rice, Plain (White or Polished) Processed (Packaged)', rows: 2, firstSeen: new Date('2022-08-31'), lastSeen: new Date('2024-01-15') },
      { code: '53A--01', industry: '53', description: 'Lipstick, with or without color', rows: 1, firstSeen: new Date('2025-03-02'), lastSeen: new Date('2025-03-02') },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/ACME|FEI|300123/);
  });

  it('accepts the long column names too', () => {
    const csv = 'Product Code,Product Code Description,Refusal Date\n53A--01,Lipstick,01/02/2025';
    expect(readRefusalCsv(csv).codes[0]).toMatchObject({ code: '53A--01', description: 'Lipstick' });
  });

  it('says which columns it found when there is no product code column', () => {
    expect(() => readRefusalCsv('FirmName,Country\nX,Y')).toThrow(KnownCodeFileError);
    expect(() => readRefusalCsv('FirmName,Country\nX,Y')).toThrow(/columns: FirmName, Country/);
  });

  it('reads Import Alert product lines from the saved page', () => {
    const r = readImportAlertPage(ALERT_HTML);
    expect(r.published?.toISOString()).toBe('2026-12-14T00:00:00.000Z');
    expect(r.codes.map((c) => [c.code, c.description])).toEqual([
      ['02D--02', 'Rice, Plain (White or Polished) Processed (Packaged)'],
      ['21H-H05', 'Dates, Dried or Paste, Ntrl/Artfcl Dried'],
      ['24N--25', 'Spinach (Microgreen) & Greens'],
    ]);
    expect(r.codes[0].firstSeen).toEqual(new Date('2026-12-14'));
  });

  it('turns HTML blocks into lines and drops scripts', () => {
    expect(pageText('<p>a</p><script>x()</script><div>b<br>c</div>')).toBe('a\nb\nc\n');
  });
});

describe('the loader command', () => {
  it('reads its arguments and refuses nonsense', () => {
    expect(parseArgs(['--refusals', 'r.csv', '--import-alert', 'a.html', '--import-alert', 'b.html', '--dry-run']))
      .toEqual({ refusals: ['r.csv'], alerts: ['a.html', 'b.html'], filings: false, dryRun: true });
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(['--refusals'])).toThrow(/needs a file/);
    expect(() => parseArgs(['--everything'])).toThrow(/unknown argument/);
  });
});

function fakeDb(rows: Array<Record<string, unknown>> = []) {
  return {
    fdaReferenceProductCode: {
      findMany: vi.fn(async () => rows),
      findUnique: vi.fn(async () => null),
      update: vi.fn((a: { where: unknown; data: unknown }) => ({ op: 'update', ...a })),
      createMany: vi.fn((a: { data: unknown[]; skipDuplicates: boolean }) => ({ op: 'createMany', ...a })),
    },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
    $queryRaw: vi.fn(async () => [] as unknown[]),
  };
}

describe('loadKnownCodes', () => {
  const code = (c: string, desc?: string, rows = 1, seen = '2025-01-01') => ({
    code: c, industry: c.slice(0, 2), description: desc, rows, firstSeen: new Date(seen), lastSeen: new Date(seen),
  });

  it('adds new codes with their source', async () => {
    const db = fakeDb();
    expect(await loadKnownCodes(db as never, 'fda-refusals', [code('53A--01', 'Lipstick', 3)])).toEqual({ added: 1, updated: 0 });
    expect(db.fdaReferenceProductCode.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ code: '53A--01', industry: '53', description: 'Lipstick', sources: ['fda-refusals'], refusalRows: 3 })],
      skipDuplicates: true,
    });
  });

  it('merges into a held code: sources joined, seen range widened, FDA refusal wording preferred', async () => {
    const held = { code: '53A--01', industry: '53', description: 'Lipstick (alert)', sources: ['fda-import-alert'], refusalRows: 0, firstSeenAt: new Date('2024-01-01'), lastSeenAt: new Date('2024-06-01') };
    const db = fakeDb([held]);
    expect(await loadKnownCodes(db as never, 'fda-refusals', [code('53A--01', 'Lipstick', 4, '2025-01-01')])).toEqual({ added: 0, updated: 1 });
    expect(db.fdaReferenceProductCode.update).toHaveBeenCalledWith({
      where: { code: '53A--01' },
      data: { description: 'Lipstick', sources: ['fda-import-alert', 'fda-refusals'], refusalRows: 4, firstSeenAt: new Date('2024-01-01'), lastSeenAt: new Date('2025-01-01') },
    });
  });

  it('never lets a code-only source erase FDA wording', async () => {
    const held = { code: '53A--01', industry: '53', description: 'Lipstick', sources: ['fda-refusals'], refusalRows: 4, firstSeenAt: new Date('2024-01-01'), lastSeenAt: new Date('2025-01-01') };
    const db = fakeDb([held]);
    await loadKnownCodes(db as never, 'filings', [code('53A--01', undefined, 0, '2026-12-01')]);
    expect(db.fdaReferenceProductCode.update.mock.calls[0][0].data).toEqual({
      description: 'Lipstick', sources: ['fda-refusals', 'filings'], firstSeenAt: new Date('2024-01-01'), lastSeenAt: new Date('2026-12-01'),
    });
  });
});

describe('searchProductCodes', () => {
  let db: ReturnType<typeof fakeDb>;
  beforeEach(() => {
    db = fakeDb();
  });

  it('limits results to the industries the program allows, most refused first', async () => {
    const r = await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS', q: 'lip' });
    expect(r.industries).toEqual(['50', '53']);
    expect(db.fdaReferenceProductCode.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { industry: { in: ['50', '53'] }, AND: [{ description: { contains: 'LIP', mode: 'insensitive' } }] },
      orderBy: [{ refusalRows: 'desc' }, { code: 'asc' }],
    }));
  });

  it('leaves out codes FDA does not take on an entry, such as an Import Alert\'s "--" for any packaging', async () => {
    const row = (code: string) => ({ code, description: 'x', industry: code.slice(0, 2), sources: ['fda-import-alert'] });
    db.fdaReferenceProductCode.findMany.mockResolvedValueOnce([row('16A--45'), row('16AEE45')]);
    expect((await searchProductCodes(db as never, { orgId: 'org-1', q: 'tuna' })).known.map((k) => k.code)).toEqual(['16AEE45']);
  });

  it('reads a query that starts with two digits as a code, spaces or not', async () => {
    await searchProductCodes(db as never, { orgId: 'org-1', q: '53 a' });
    expect(db.fdaReferenceProductCode.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { code: { startsWith: '53A' } } }));
  });

  it('offers a typed whole code it has not seen, saying whether it fits', async () => {
    const r = await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS', q: '53A--99' });
    expect(r.typed).toEqual({ code: '53A--99', valid: true, industryFits: true, known: false, listed: false, description: expect.stringMatching(/Baby Products/) });
    expect((await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS', q: '53GK-05' })).typed).toMatchObject({ known: false, listed: true });
    const wrong = await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS', q: '16A--99' });
    expect(wrong.typed).toMatchObject({ valid: true, industryFits: false });
  });

  it("finds products in FDA's own list, inside the program's industries", async () => {
    const r = await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS', q: 'lipstick' });
    expect(r.products[0]).toMatchObject({ code: '53G--05', complete: false });
    expect((await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS' })).products).toEqual([]);
  });

  it("names a past code from FDA's list when no refusal or alert describes it", async () => {
    db.$queryRaw.mockResolvedValue([{ code: '53GK-05', last: new Date('2026-12-01') }]);
    const r = await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS' });
    expect(r.usedBefore[0].description).toMatch(/^Lipstick.* · Sticks$/);
  });

  it("puts the org's own past codes first, with FDA's wording, and keeps them out of the rest", async () => {
    db.$queryRaw.mockResolvedValue([{ code: '53GK-05', last: new Date('2026-12-01') }, { code: '16A--01', last: new Date('2026-11-01') }]);
    db.fdaReferenceProductCode.findMany
      .mockResolvedValueOnce([{ code: '53GK-05', description: 'Lipstick', industry: '53', sources: ['fda-refusals'] }, { code: '53GK-01', description: 'Lip gloss', industry: '53', sources: ['fda-refusals'] }])
      .mockResolvedValueOnce([{ code: '53GK-05', description: 'Lipstick', sources: ['fda-refusals'] }]);
    const r = await searchProductCodes(db as never, { orgId: 'org-1', program: 'COS' });
    expect(r.usedBefore).toEqual([{ code: '53GK-05', industry: '53', description: 'Lipstick', sources: ['fda-refusals'], lastUsedAt: '2026-12-01T00:00:00.000Z' }]);
    expect(r.known.map((k) => k.code)).toEqual(['53GK-01']);
  });
});
