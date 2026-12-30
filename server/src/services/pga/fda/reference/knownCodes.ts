/**
 * Known FDA product codes, read from what FDA itself publishes (FDA PGA spec,
 * "Reference data"). FDA publishes no product code file or API; the codes
 * with FDA's own descriptions come from:
 *
 *  - FDA Data Dashboard import refusals (refusals since Oct 1 2016, weekly):
 *    the "Download Dataset" CSV. Its field names per the dashboard's API
 *    definitions are ProductCode, ProductCodeDescription, IndustryCode and
 *    RefusalDate; the export may use the long names ("Product Code", ...),
 *    so headers are matched with case, spaces and punctuation ignored.
 *  - Import Alert pages (accessdata.fda.gov/cms_ia), saved as HTML or text:
 *    each Red List product line starts with the code written with spaces,
 *    "02 D - - 02 Rice, Plain (White or Polished) Processed (Packaged)".
 *
 * Only the code, its industry and FDA's description are kept. Firm names,
 * addresses, FEIs and charges in these files are not read.
 */
import { FDA_PRODUCT_CODE_PATTERN } from '../../../../data/fda/productCode.js';

export type KnownCodeSource = 'fda-refusals' | 'fda-import-alert' | 'filings';

export interface KnownCode {
  code: string;
  industry: string;
  description?: string;
  /** Rows naming the code in this source (refusals only; used to rank). */
  rows: number;
  firstSeen: Date;
  lastSeen: Date;
}

/** A 7-character code as FDA writes it in any of its sources, or undefined. */
export function normalizeProductCode(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const code = raw.replace(/\s+/g, '').toUpperCase();
  return FDA_PRODUCT_CODE_PATTERN.test(code) ? code : undefined;
}

// ── CSV ────────────────────────────────────────────────────

/** RFC 4180 rows: quoted fields may hold commas, doubled quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** MM/DD/YYYY, YYYY-MM-DD (with or without a time), as a UTC date. */
export function parseFdaDate(raw: string | undefined): Date | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return new Date(Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])));
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return undefined;
}

export class KnownCodeFileError extends Error {}

function add(map: Map<string, KnownCode>, code: string, description: string | undefined, seen: Date, rows: number): void {
  const held = map.get(code);
  const desc = description?.replace(/\s+/g, ' ').trim().slice(0, 200) || undefined;
  if (!held) {
    map.set(code, { code, industry: code.slice(0, 2), description: desc, rows, firstSeen: seen, lastSeen: seen });
    return;
  }
  held.rows += rows;
  if (seen < held.firstSeen) held.firstSeen = seen;
  if (seen > held.lastSeen) {
    held.lastSeen = seen;
    // FDA's newest wording for the code wins.
    if (desc) held.description = desc;
  } else if (!held.description && desc) held.description = desc;
}

/**
 * Codes in a Data Dashboard import refusals CSV. Rows without a valid
 * 7-character code are skipped and counted. `loadedAt` dates rows the file
 * gives no refusal date for.
 */
export function readRefusalCsv(text: string, loadedAt = new Date()): { codes: KnownCode[]; rows: number; skipped: number } {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new KnownCodeFileError('The refusals file is empty.');
  const col = (...names: string[]) => header.findIndex((h) => names.includes(headerKey(h)));
  const codeAt = col('productcode');
  const descAt = col('productcodedescription', 'productdescription');
  const dateAt = col('refusaldate');
  if (codeAt < 0) {
    throw new KnownCodeFileError(`No product code column in the refusals file (columns: ${header.slice(0, 12).join(', ')}).`);
  }
  const map = new Map<string, KnownCode>();
  let skipped = 0;
  for (const r of rows) {
    const code = normalizeProductCode(r[codeAt]);
    if (!code) {
      skipped++;
      continue;
    }
    add(map, code, descAt >= 0 ? r[descAt] : undefined, parseFdaDate(dateAt >= 0 ? r[dateAt] : undefined) ?? loadedAt, 1);
  }
  return { codes: [...map.values()], rows: rows.length, skipped };
}

// ── Import Alert pages ─────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Page text with one line per block; HTML tags dropped, entities decoded. */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol|dd|dt)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e.toLowerCase()] ?? (e.startsWith('#') ? String.fromCharCode(Number(e.slice(1))) : m));
}

/** "02 D - - 02 Rice, ...": industry, class, subclass, PIC, product, then FDA's description. */
const ALERT_LINE = /^[\s_*]*(\d{2})\s*([A-Z0-9])\s*([A-Z-])\s*([A-Z-])\s*([A-Z0-9]{2})[\s_*]+([A-Za-z(].*?)\s*$/;
const PUBLISHED = /Published Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i;

/** Product lines of one Import Alert page (HTML or its text). */
export function readImportAlertPage(page: string, loadedAt = new Date()): { codes: KnownCode[]; published?: Date } {
  const text = /<[a-z][\s\S]*>/i.test(page) ? pageText(page) : page;
  const published = parseFdaDate(PUBLISHED.exec(text)?.[1]);
  const map = new Map<string, KnownCode>();
  for (const line of text.split(/\r?\n/)) {
    const m = ALERT_LINE.exec(line);
    if (!m) continue;
    const code = normalizeProductCode(m.slice(1, 6).join(''));
    if (code) add(map, code, m[6], published ?? loadedAt, 0);
  }
  return { codes: [...map.values()], published };
}
