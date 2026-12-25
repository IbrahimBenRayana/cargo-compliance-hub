/**
 * Bulk invoice-line CSV import.
 *
 * A pro filing an 80-line apparel entry keys from a spreadsheet, not a
 * card-per-item form. This service turns a CSV (the published template)
 * into wizard-shaped invoice items, validating every row against the
 * SAME abiItemSchema the wizard and transmit path enforce — an imported
 * item can never be laxer than a typed one.
 *
 * Errors are per-row and spreadsheet-addressed (header = row 1, first
 * data row = 2) so users fix the file in Excel, not by counting.
 * CSV only by design: the template opens and saves in Excel/Sheets;
 * an XLSX parser dependency isn't worth its supply-chain surface.
 */
import { z } from 'zod';
import { SPI_CLAIM_CODES } from '../abi-engine/refdata/spiCodes.js';

// ─── Public shapes ──────────────────────────────────────────────────

export interface LineImportRowError {
  /** 1-based spreadsheet row (header is row 1). */
  row: number;
  field: string;
  message: string;
}

export interface LineImportItem {
  sku: string;
  htsNumber: string;
  description: string;
  origin: { country: string };
  values: { currency: string; exchangeRate?: number; totalValueOfGoods: number };
  quantity1: string;
  /** For a tariff with two reporting units (optional column). */
  quantity2?: string;
  weight: { gross: string; uom: string };
  /** Whole U.S. dollars (optional column). */
  chargesUsd?: number;
  /** Chapter 99 numbers, 8 digits each (optional column). */
  additionalHtsNumbers?: string[];
  /** Trade program claim, AE Table 8 (optional column). */
  spiClaimCode?: string;
  parties: Array<{
    type: 'manufacturer' | 'buyer';
    name?: string;
    address?: string;
    city?: string;
    postalCode?: string;
    country?: string;
    taxId?: string;
  }>;
}

export interface LineImportResult {
  /** Valid items, in file order. */
  items: LineImportItem[];
  errors: LineImportRowError[];
  /** Non-blank data rows seen. */
  totalRows: number;
}

export const MAX_IMPORT_ROWS = 1000;

const REQUIRED_COLUMNS = [
  'sku',
  'hts_number',
  'description',
  'origin_country',
  'total_value',
  'quantity1',
  'gross_weight',
  'weight_uom',
] as const;

const ALL_COLUMNS = [
  ...REQUIRED_COLUMNS,
  'currency',
  'exchange_rate',
  'manufacturer_name',
  'manufacturer_address',
  'manufacturer_city',
  'manufacturer_country',
  'buyer_tax_id',
  'chapter99_numbers',
  'spi_claim',
  'quantity2',
  'charges_usd',
  'manufacturer_postal_code',
] as const;

/** Downloadable template: header + one example row. */
export const LINE_IMPORT_TEMPLATE = [
  ALL_COLUMNS.join(','),
  // The CN battery stack CERT accepted: 301 review, NT52 CN, 232 auto parts.
  'BAT-01,8507.60.0030,LITHIUM ION BATTERY PACKS,CN,10000,500 NO,2646,LB,USD,1,SHENZHEN BATTERY CO,1123 PUDONG AVE,SHENZHEN,CN,26-164751100,9903.91.06 9903.05.31 9903.94.06,,1150 KG,400,200120',
].join('\n');

// ─── CSV parsing (RFC-4180 quotes, CRLF-tolerant) ───────────────────

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const push = () => { row.push(field); field = ''; };
  const pushRow = () => { push(); rows.push(row); row = []; };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === ',') { push(); i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { pushRow(); i++; continue; }
    field += ch; i++;
  }
  if (field !== '' || row.length > 0) pushRow();
  return rows;
}

// ─── Row → item mapping ─────────────────────────────────────────────

// Mirrors the required scalars of schemas/abiDocument.ts abiItemSchema.
const importedItemSchema = z.object({
  sku: z.string().min(1, 'SKU is required').max(100),
  htsNumber: z.string().regex(/^\d{10}$/, 'HTS must be 10 digits'),
  description: z.string().min(1, 'Description is required').max(500),
  origin: z.object({ country: z.string().regex(/^[A-Z]{2}$/, 'Origin must be a 2-letter country code') }),
  values: z.object({
    currency: z.string().length(3, 'Currency must be a 3-letter code'),
    exchangeRate: z.number().positive('Exchange rate must be > 0').max(8, 'Exchange rate cannot exceed 8').optional(),
    totalValueOfGoods: z.number({ message: 'Type the value of the goods (0 only if it is zero)' }).nonnegative('Value must be ≥ 0'),
  }),
  quantity1: z.string().min(1, 'Quantity is required').max(30, 'Quantity is too long'),
  quantity2: z.string().max(30, 'Second quantity is too long').optional(),
  weight: z.object({
    gross: z.string().min(1, 'Gross weight is required'),
    uom: z.enum(['K', 'L'], { message: 'Weight unit must be KG or LB' }),
  }),
  chargesUsd: z.number({ message: 'Charges must be a number' }).int('Charges are whole dollars').nonnegative('Charges must be ≥ 0').optional(),
  parties: z.array(z.object({}).passthrough()).min(1),
  additionalHtsNumbers: z
    .array(z.string().regex(/^99\d{6}$/, 'Chapter 99 numbers are 8 digits starting with 99'))
    .max(31)
    .refine((l) => new Set(l).size === l.length, 'A chapter 99 number is listed twice')
    .optional(),
  spiClaimCode: z.enum(SPI_CLAIM_CODES, { message: 'Not a CBP trade program claim code (AE Table 8)' }).optional(),
});

/** Which template column produced a given schema path (for row errors). */
const FIELD_TO_COLUMN: Record<string, string> = {
  sku: 'sku',
  htsNumber: 'hts_number',
  description: 'description',
  'origin.country': 'origin_country',
  'values.currency': 'currency',
  'values.exchangeRate': 'exchange_rate',
  'values.totalValueOfGoods': 'total_value',
  quantity1: 'quantity1',
  quantity2: 'quantity2',
  'weight.gross': 'gross_weight',
  'weight.uom': 'weight_uom',
  chargesUsd: 'charges_usd',
  parties: 'manufacturer_name',
  additionalHtsNumbers: 'chapter99_numbers',
  spiClaimCode: 'spi_claim',
};

function parseNumber(raw: string): number {
  const text = raw.replace(/,/g, '').trim();
  // Number('') is 0: an empty cell is no answer, not zero.
  return text === '' ? NaN : Number(text);
}

function normaliseWeightUom(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (upper === 'KG' || upper === 'K') return 'K';
  if (upper === 'LB' || upper === 'LBS' || upper === 'L') return 'L';
  return upper; // schema rejects with a readable message
}

export function parseLineImportCsv(text: string): LineImportResult {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ''));
  if (rows.length === 0) {
    return { items: [], errors: [{ row: 1, field: '', message: 'The file is empty.' }], totalRows: 0 };
  }

  // Header: case-insensitive, space/underscore tolerant.
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    return {
      items: [],
      errors: [{ row: 1, field: missing[0], message: `Header is missing required column(s): ${missing.join(', ')}` }],
      totalRows: 0,
    };
  }
  const col = (name: string, row: string[]): string => {
    const idx = header.indexOf(name);
    return idx === -1 ? '' : (row[idx] ?? '').trim();
  };

  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    return {
      items: [],
      errors: [{ row: 1, field: '', message: `Import at most ${MAX_IMPORT_ROWS} rows per file (got ${dataRows.length}).` }],
      totalRows: dataRows.length,
    };
  }

  const items: LineImportItem[] = [];
  const errors: LineImportRowError[] = [];

  dataRows.forEach((raw, index) => {
    const rowNumber = index + 2; // header is spreadsheet row 1

    const parties: LineImportItem['parties'] = [];
    const mfrName = col('manufacturer_name', raw);
    if (mfrName) {
      parties.push({
        type: 'manufacturer',
        name: mfrName,
        ...(col('manufacturer_address', raw) && { address: col('manufacturer_address', raw) }),
        ...(col('manufacturer_city', raw) && { city: col('manufacturer_city', raw) }),
        ...(col('manufacturer_postal_code', raw) && { postalCode: col('manufacturer_postal_code', raw) }),
        ...(col('manufacturer_country', raw) && { country: col('manufacturer_country', raw).toUpperCase() }),
      });
    }
    const buyerTaxId = col('buyer_tax_id', raw);
    if (buyerTaxId) parties.push({ type: 'buyer', taxId: buyerTaxId });

    if (parties.length === 0) {
      errors.push({
        row: rowNumber,
        field: 'manufacturer_name',
        message: 'Each line needs at least one party — fill manufacturer_name (and country) or buyer_tax_id.',
      });
      return;
    }

    const candidate: LineImportItem = {
      sku: col('sku', raw),
      htsNumber: col('hts_number', raw).replace(/\D/g, ''),
      description: col('description', raw),
      origin: { country: col('origin_country', raw).toUpperCase() },
      values: {
        currency: (col('currency', raw) || 'USD').toUpperCase(),
        ...(col('exchange_rate', raw) !== '' && { exchangeRate: parseNumber(col('exchange_rate', raw)) }),
        totalValueOfGoods: parseNumber(col('total_value', raw)),
      },
      quantity1: col('quantity1', raw),
      weight: {
        gross: col('gross_weight', raw).replace(/,/g, ''),
        uom: normaliseWeightUom(col('weight_uom', raw)),
      },
      parties,
    };
    // Space, comma or semicolon separated; dots optional.
    const ch99 = col('chapter99_numbers', raw).split(/[\s,;]+/).map((n) => n.replace(/\./g, '')).filter(Boolean);
    if (ch99.length > 0) candidate.additionalHtsNumbers = ch99;
    const spi = col('spi_claim', raw).toUpperCase();
    if (spi) candidate.spiClaimCode = spi;
    const quantity2 = col('quantity2', raw);
    if (quantity2) candidate.quantity2 = quantity2;
    const charges = col('charges_usd', raw);
    if (charges) candidate.chargesUsd = parseNumber(charges);

    const parsed = importedItemSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path.join('.');
        errors.push({
          row: rowNumber,
          field: FIELD_TO_COLUMN[path] ?? FIELD_TO_COLUMN[String(issue.path[0])] ?? path,
          message: issue.message,
        });
      }
      return;
    }
    items.push(candidate);
  });

  return { items, errors, totalRows: dataRows.length };
}
