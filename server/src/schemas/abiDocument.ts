import { z } from 'zod';
import { SPI_CLAIM_CODES } from '../abi-engine/refdata/spiCodes.js';
import { CTPAT_STATUSES } from '../services/cbp/ctpatRules.js';
import { chosenClient } from './filing.js';

// ─── Primitive helpers ──────────────────────────────────────────────────

const YYYYMMDD = z.string().regex(/^\d{8}$/, 'Date must be YYYYMMDD');
const TwoDigit = z.string().regex(/^\d{2}$/);
const CountryCode = z.string().regex(/^[A-Z]{2}$/, 'ISO-3166 alpha-2');
const USState = z.string().regex(/^[A-Z]{2}$/);
// Schedule D district/port: 4 digits, never the '0000' unknown placeholder
// (the AE 10/20-records take exactly 4; audit UFF-03).
const ScheduleDPort = z.string().regex(/^(?!0000)\d{4}$/, 'Use the 4-digit CBP Schedule D port code');

// ─── ABI document sub-schemas ───────────────────────────────────────────

const abiDatesSchema = z.object({
  entryDate: YYYYMMDD,
  importDate: YYYYMMDD,
  arrivalDate: YYYYMMDD,
});

const abiLocationSchema = z.object({
  portOfEntry: ScheduleDPort,
  destinationStateUS: USState,
});

// Number formats CBP takes for the importer and the consignee on the 11-Record (Entry Summary
// Create/Update usage note f, ESF-144): IRS number with an optional
// 2-character suffix, SSN, or CBP-assigned (YYDDPP-NNNNN). Kept as typed: the
// codec space-fills the 12-character field.
const PARTY_NUMBER_PATTERN = /^(?:\d{2}-\d{7}(?:[A-Z0-9]{2})?|\d{3}-\d{2}-\d{4}|\d{6}-\d{5})$/;
const PARTY_NUMBER_MESSAGE =
  'Use an EIN (12-3456789, or 12-3456789AB with a suffix), an SSN (123-45-6789) or a CBP-assigned number (261303-12345), with the hyphens';

const abiIORSchema = z.object({
  number: z.string().min(1).max(50).regex(PARTY_NUMBER_PATTERN, PARTY_NUMBER_MESSAGE),
  name: z.string().min(1).max(255),
  // 19 CFR 141.22 declaration (15-Record). Optional here: required at
  // transmission from CBP's cutover date (services/cbp/iorDeclaration.ts).
  usImporterOfRecord: z.boolean().optional(),
  brokerActingAsIor: z.boolean().optional(),
  principalOnPoa: z.string().max(12).optional(),
  // Wizard attestation box next to a U.S. declaration; the server stamps
  // who ticked it and when (services/abi/iorAttestation.ts).
  usIorAttested: z.boolean().optional(),
  // The importer's (or principal's) CTPAT status as the user states it;
  // drives pre-send warnings only (services/cbp/ctpatRules.ts).
  ctpatStatus: z.enum(CTPAT_STATUSES).optional(),
});

const abiBondSchema = z.object({
  type: z.enum(['8', '9']), // CC: only "8" continuous or "9" single-transaction
  // CBP-issued 3-character surety company code (e.g. "050", "211"). Distinct
  // from `taxId` which is the bond *holder*'s tax ID.
  suretyCode: z.string().regex(/^[A-Z0-9]{3}$/, 'Surety codes are 3 characters'),
  taxId: z.string().min(1).max(50),
  /** Single transaction bond (type 9) amount in whole dollars (ESF-158). */
  stbAmount: z.number().int().positive().max(9_999_999_999).optional(),
});

// Payment type (CATAIR ESF-31): 1 individual; 2/3/5 daily statement;
// 6/7/8 periodic monthly statement. Which statement fields apply depends on
// the type (usage note y), enforced in abiDocumentBodySchema below.
const abiPaymentSchema = z.object({
  typeCode: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(5), z.literal(6), z.literal(7), z.literal(8)]),
  preliminaryStatementDate: YYYYMMDD.optional(),
  periodicStatementMonth: z.string().regex(/^(0[1-9]|1[0-2])$/, 'Statement month must be 01-12').optional(),
  /** The statement client branch CBP approved at the port (10 record pos 60-61), statement types only. */
  statementBranch: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2}$/, 'A statement branch has 2 letters or digits').optional(),
});

const abiConsigneeSchema = z.object({
  name: z.string().min(1).max(255),
  taxId: z
    .string()
    .min(1)
    .max(50)
    .regex(
      PARTY_NUMBER_PATTERN,
      PARTY_NUMBER_MESSAGE,
    ),
  address: z.string().min(1).max(255),
  city: z.string().min(1).max(100),
  state: z.string().min(1).max(10),
  postalCode: z.string().min(1).max(20),
  country: CountryCode,
});

const abiBillSchema = z.object({
  type: z.string().min(1).max(2), // "M" master, "H" house
  mBOL: z.string().min(1).max(100),
  // hBOL: CC requires this property AND rejects empty strings. For
  // non-consolidated (master-only) shipments the CBP convention is to
  // set hBOL = mBOL. The wizard auto-fills this on the client; the
  // schema enforces non-empty so we never ship a value CC will reject.
  hBOL: z.string().min(1).max(100),
  groupBOL: z.enum(['Y', 'N']).default('N'),
  /** Who issued the bills, as SCACs (abi-engine/payload/bills.ts). */
  issuerCode: z.string().regex(/^[A-Z]{4}$/, 'SCACs are 4 letters').optional(),
  houseIssuerCode: z.string().regex(/^[A-Z]{4}$/, 'SCACs are 4 letters').optional(),
});

const abiCarrierSchema = z.object({
  code: z.string().min(1).max(10), // SCAC
  /** 20-record conveyance name; required for vessel entries (abi-engine/payload/migrateV1.ts). */
  vesselName: z.string().max(20, 'At most 20 characters').optional(),
});

const abiPortsSchema = z.object({
  portOfUnlading: ScheduleDPort,
  foreignPortOfLading: z.string().regex(/^\d{5}$/, 'Use the 5-digit Schedule K foreign port code').optional(),
});

const abiPartySchema = z.object({
  type: z.enum(['manufacturer', 'seller', 'buyer', 'shipTo']),
  loadFrom: z.string().optional(), // shipTo only: "buyer" etc
  taxId: z.string().optional(),
  name: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().optional(),
  telephone: z.string().optional(),
  email: z.string().optional(),
  pointOfContact: z.string().optional(),
});

const abiAdCvdCaseSchema = z
  .object({
    caseNumber: z.string().regex(/^[AC]-?\d{3}-?\d{3}-?\d{3}$/i, "Case number looks like A-570-967-000 (A antidumping, C countervailing)"),
    bondOrCash: z.enum(['B', 'C']),
    rateType: z.enum(['A', 'S']),
    rate: z.number().nonnegative().max(99999),
    quantity: z.number().positive().optional(),
  })
  .refine((c) => c.rateType === 'A' || c.quantity !== undefined, {
    path: ['quantity'],
    message: 'A specific (per-unit) rate needs the quantity',
  });

/**
 * One agency (PGA) declaration on a line (docs/specs/fda-pga.md). The
 * envelope is checked here; `data` is checked by the agency's adapter at
 * preflight and transmit. Saved only while FDA_PGA is on for the user.
 */
export const abiPgaDeclarationSchema = z.object({
  agency: z.string().regex(/^[A-Z]{3}$/, 'Agency code is 3 letters, e.g. FDA'),
  program: z.string().regex(/^[A-Z0-9]{1,4}$/).optional(),
  processing: z.string().regex(/^[A-Z0-9]{1,4}$/).optional(),
  disclaimer: z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G']).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

const abiItemSchema = z.object({
  sku: z.string().min(1).max(100),
  htsNumber: z.string().regex(/^\d{10}$/, 'HTS must be 10 digits'),
  /**
   * Chapter 99 numbers (Section 301, 232, NT52 and other programs) claimed
   * alongside the base classification above, 8 digits each. The migrator
   * puts them in CBP's program order, ahead of the base; value and
   * quantity stay on the base (abi-engine/payload/ch99.ts). Capped at 31 so
   * a line stays within the engine's 32-tariff maximum.
   */
  additionalHtsNumbers: z
    .array(z.string().regex(/^99\d{6}$/, 'Chapter 99 numbers are 8 digits starting with 99'))
    .max(31)
    .refine((list) => new Set(list).size === list.length, 'Each Chapter 99 number can be claimed once per line')
    .optional(),
  /** Trade agreement / special program claim (AE Table 8), e.g. 'S' for USMCA. */
  spiClaimCode: z.enum(SPI_CLAIM_CODES).optional(),
  /** AD/CVD cases (entry type 03, usage note ff); a line carries at most two. */
  adCvdCases: z.array(abiAdCvdCaseSchema).min(1).max(2).optional(),
  description: z.string().min(1).max(500),
  origin: z.object({ country: CountryCode }),
  values: z.object({
    currency: z.string().length(3),
    // Not used for CBP: foreign values convert at CBP's certified rate
    // (services/cbp/currency.ts). Kept for entries saved with one.
    exchangeRate: z.number().optional(),
    totalValueOfGoods: z.number().nonnegative(),
  }),
  /** In the tariff's first reporting unit; a unit code may follow ("500 KG"). */
  quantity1: z.string().min(1).max(30),
  /** For a tariff with two reporting units (refdata/htsUnits.ts). */
  quantity2: z.string().max(30).optional(),
  weight: z.object({
    gross: z.string().min(1),
    uom: z.string().min(1).max(3), // "K" kg, "L" lb
  }),
  /** Freight, insurance and other costs without duty, whole U.S. dollars (AE usage note v; 7501 block 36B). */
  chargesUsd: z.number().int('Charges are whole dollars').nonnegative().max(9_999_999_999).optional(),
  aluminumPercentage: z.number().min(0).max(100).optional().default(0),
  steelPercentage: z.number().min(0).max(100).optional().default(0),
  copperPercentage: z.number().min(0).max(100).optional().default(0),
  cottonFeeExemption: z.enum(['Y', 'N']).optional().default('N'),
  autoPartsExemption: z.enum(['Y', 'N']).optional().default('N'),
  otherThanCompletedKitchenParts: z.enum(['Y', 'N']).optional().default('N'),
  informationalMaterialsExemption: z.enum(['Y', 'N']).optional().default('N'),
  religiousPurposes: z.enum(['Y', 'N']).optional().default('N'),
  agriculturalExemption: z.enum(['Y', 'N']).optional().default('N'),
  // CC accepts only [null, 1..9] — 0 is rejected. Default to undefined so
  // the field is omitted entirely unless the user explicitly picks a value.
  semiConductorExemption: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9)]).nullable().optional(),
  parties: z.array(abiPartySchema).min(1),
  pga: z.array(abiPgaDeclarationSchema).max(9).optional(),
});

const abiInvoiceSchema = z.object({
  purchaseOrder: z.string().min(1).max(100),
  invoiceNumber: z.string().min(1).max(100),
  exportDate: YYYYMMDD,
  // 19 CFR 152.102(g): 'Y' when buyer and seller are related. Intercompany
  // imports are a very large share of US import value, so 'N'-only excluded
  // most mid-market importers outright.
  //
  // The indicator is declarative — it flags the transaction for CBP's
  // valuation review and does NOT require extra fields on the entry summary
  // (the native engine writes it to AE 40-record column 56 and nothing else
  // changes). Transaction value must still be arm's-length-defensible, which
  // is the filer's determination to make, not ours to block.
  // It is a declaration, so no answer is never read as 'N'.
  relatedParties: z.enum(['Y', 'N']),
  countryOfExport: CountryCode,
  currency: z.string().length(3),
  exchangeRate: z.number().optional(), // unused, see item.values
  items: z.array(abiItemSchema).min(1),
});

const abiManifestSchema = z.object({
  bill: abiBillSchema,
  carrier: abiCarrierSchema,
  ports: abiPortsSchema,
  quantity: z.string().min(1),
  quantityUOM: z.string().min(1).max(5), // Appendix B, e.g. CT (carton)
  invoices: z.array(abiInvoiceSchema).min(1),
});

// ─── Full ABI document body (the `body[0]` object in the CC payload) ────

// Base schema (a plain ZodObject so it stays `.deepPartial()`-able).
/** Every field present and well-formed, without the transmit-time
 *  cross-field rules: enough to price an entry (dutyEstimate). */
export const abiDocumentBodyBaseSchema = z.object({
  // 01 = consumption (formal), 11 = informal, 86 = de minimis (Section 321,
  // sub-$800 — cargo-release only, no formal entry summary).
  entryType: z.enum(['01', '03', '11', '86']),
  modeOfTransport: TwoDigit,
  // Filer-assigned entry number. CBP / CustomsCity do NOT assign this —
  // the broker draws it from their pre-issued block (e.g. "S4G12580927" or
  // "S4G-1258092-7"). Hyphens are stripped on transmit by the mapper.
  entryNumber: z
    .string()
    .regex(
      /^[A-Z0-9-]{9,13}$/,
      'Entry number must be 9–13 chars (letters, digits, hyphens)',
    ),
  dates: abiDatesSchema,
  location: abiLocationSchema,
  ior: abiIORSchema,
  bond: abiBondSchema,
  payment: abiPaymentSchema,
  firms: z.string().min(1).max(10),
  entryConsignee: abiConsigneeSchema,
  manifest: z.array(abiManifestSchema).min(1),
});

// Validated schema used at transmit time — adds the cross-field rules
// that `.deepPartial()` can't survive (audit FNA-02, usage note y):
// statement fields follow the payment type, and the statement date cannot
// be earlier than the entry date.
/**
 * Entry rules beyond field shapes (payment statements, bond amount, AD/CVD vs
 * type 03, vessel lading port). Shared by the schema below and the native
 * send/preflight, which builds from a draft and must refuse the same things.
 * Tolerates partial drafts: a missing section is not reported here.
 */
export function entryRuleIssues(b: any): Array<{ path: (string | number)[]; message: string }> {
  const out: Array<{ path: (string | number)[]; message: string }> = [];
  const at = (path: (string | number)[], message: string) => out.push({ path, message });
  const p = b?.payment;
  if (p?.typeCode !== undefined) {
    const { typeCode, preliminaryStatementDate, periodicStatementMonth, statementBranch } = p;
    if (typeCode === 1) {
      if (statementBranch) at(['payment', 'statementBranch'], 'Individual payment (type 1) has no statement branch');
      if (preliminaryStatementDate) at(['payment', 'preliminaryStatementDate'], 'Individual payment (type 1) has no statement date');
      if (periodicStatementMonth) at(['payment', 'periodicStatementMonth'], 'Individual payment (type 1) has no statement month');
    } else {
      if (!preliminaryStatementDate) {
        at(['payment', 'preliminaryStatementDate'], 'Statement payment needs a preliminary statement date');
      } else if (b.dates?.entryDate && preliminaryStatementDate < b.dates.entryDate) {
        at(['payment', 'preliminaryStatementDate'], 'Preliminary Statement Date must be on or after the Entry Date');
      }
      const monthly = typeCode === 6 || typeCode === 7 || typeCode === 8;
      if (monthly && !periodicStatementMonth) at(['payment', 'periodicStatementMonth'], 'Periodic monthly statement needs the statement month');
      if (!monthly && periodicStatementMonth) at(['payment', 'periodicStatementMonth'], 'Only periodic monthly statements (types 6-8) have a statement month');
    }
  }
  if (b?.bond?.type === '9' && !b.bond.stbAmount) at(['bond', 'stbAmount'], 'A single transaction bond needs its amount');
  if (b?.bond?.type === '8' && b.bond.stbAmount) at(['bond', 'stbAmount'], 'A continuous bond has no transaction amount');
  const manifests: any[] = Array.isArray(b?.manifest) ? b.manifest : [];
  const items = manifests.flatMap((m) => (m?.invoices ?? []).flatMap((inv: any) => inv?.items ?? []));
  const withCases = items.some((it: any) => (it?.adCvdCases?.length ?? 0) > 0);
  if (b?.entryType === '03' && !withCases) at(['entryType'], 'Entry type 03 needs at least one AD/CVD case on a line');
  if (b?.entryType && b.entryType !== '03' && withCases) at(['entryType'], 'Lines with AD/CVD cases are filed as entry type 03');
  if (b?.modeOfTransport === '10' || b?.modeOfTransport === '11') {
    manifests.forEach((m, i) => {
      const foreignExport = (m?.invoices ?? []).some((inv: any) => inv?.countryOfExport && inv.countryOfExport !== 'US');
      if (foreignExport && !m?.ports?.foreignPortOfLading) {
        at(['manifest', i, 'ports', 'foreignPortOfLading'], 'Vessel entries need the foreign port of lading (ACE F429)');
      }
    });
  }
  return out;
}

export const abiDocumentBodySchema = abiDocumentBodyBaseSchema.superRefine((b, ctx) => {
  for (const issue of entryRuleIssues(b)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: issue.path, message: issue.message });
});

export type ABIDocumentBody = z.infer<typeof abiDocumentBodySchema>;

// ─── Draft / partial schemas for wizard steps ───────────────────────────

// Every field is optional at draft creation/update time so the wizard can
// save partial state between steps. The full schema above is only enforced
// at transmit time (server-side guard in POST /:id/send).

export const abiDocumentDraftSchema = abiDocumentBodyBaseSchema.deepPartial();

export type ABIDocumentDraft = z.infer<typeof abiDocumentDraftSchema>;

/**
 * The same shape with the content checks taken off, for saving from the app:
 * a half-typed entry number or an empty line must not lose the user's work.
 * Types and known keys still hold; an emptied number or choice is "not
 * answered". Everything is checked again by abiDocumentBodySchema on send.
 */
const unanswered = (v: unknown) => (v === null || v === '' ? undefined : v);
function lenient(schema: z.ZodTypeAny): z.ZodTypeAny {
  if (schema instanceof z.ZodObject) {
    return z.object(Object.fromEntries(Object.entries(schema.shape as z.ZodRawShape).map(([k, v]) => [k, lenient(v)]))).optional();
  }
  if (schema instanceof z.ZodArray) return z.array(lenient(schema.element)).optional();
  if (schema instanceof z.ZodEffects) return lenient(schema.innerType());
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return lenient(schema.unwrap());
  if (schema instanceof z.ZodDefault) return lenient(schema.removeDefault());
  if (schema instanceof z.ZodString) return z.string().max(5000, 'Too long to save').nullish().transform((v) => v ?? undefined);
  if (schema instanceof z.ZodNumber) return z.preprocess(unanswered, z.number().optional());
  return z.preprocess(unanswered, schema.optional());
}
const abiDocumentSaveSchema = lenient(abiDocumentBodyBaseSchema) as unknown as typeof abiDocumentDraftSchema;

// ─── Issues in words ────────────────────────────────────────────────────

const SECTION_WORDS: Record<string, string> = {
  ior: 'Importer of record', bond: 'Bond', payment: 'Payment', entryConsignee: 'Consignee',
};
const LIST_WORDS: Record<string, string> = {
  manifest: 'Manifest', invoices: 'Invoice', items: 'Line', parties: 'Party', adCvdCases: 'AD/CVD case', additionalHtsNumbers: 'Chapter 99 number',
};
const FIELD_WORDS: Record<string, string> = {
  entryType: 'Entry type', modeOfTransport: 'Mode of transport', entryNumber: 'Entry number', firms: 'FIRMS code',
  entryDate: 'Entry date', importDate: 'Import date', arrivalDate: 'Arrival date', portOfEntry: 'Port of entry',
  destinationStateUS: 'Destination state', taxId: 'Tax ID', suretyCode: 'Surety code', stbAmount: 'Bond amount', typeCode: 'Payment type',
  preliminaryStatementDate: 'Preliminary statement date', periodicStatementMonth: 'Statement month', statementBranch: 'Statement branch', postalCode: 'Postal code',
  mBOL: 'Master bill', issuerCode: 'Master bill issuer', houseIssuerCode: 'House bill issuer', hBOL: 'House bill', portOfUnlading: 'Port of unlading', foreignPortOfLading: 'Foreign port of lading',
  quantityUOM: 'Quantity unit', vesselName: 'Vessel name', purchaseOrder: 'Purchase order', invoiceNumber: 'Invoice number', exportDate: 'Export date', relatedParties: 'Related parties',
  countryOfExport: 'Country of export', exchangeRate: 'Exchange rate', sku: 'SKU', htsNumber: 'HTS number', totalValueOfGoods: 'Total value',
  quantity1: 'Quantity', quantity2: 'Second quantity', gross: 'Gross weight', chargesUsd: 'Freight and insurance charges', caseNumber: 'Case number', spiClaimCode: 'Trade program',
};
/** Containers whose child already says enough. */
const SILENT = new Set(['payload', 'dates', 'location', 'values', 'weight', 'ports', 'bill']);

/** ['manifest',0,'invoices',0,'items',1,'htsNumber'] -> "Invoice 1, line 2, HTS number". */
function fieldWords(path: (string | number)[]): string {
  const words: string[] = [];
  path.forEach((key, i) => {
    if (typeof key === 'number') return;
    const next = path[i + 1];
    if (typeof next === 'number') {
      // One manifest per entry in the app: its number says nothing.
      if (key !== 'manifest') words.push(`${LIST_WORDS[key] ?? key} ${next + 1}`);
    } else if (key === 'origin') words.push('Country of origin');
    else if (key === 'country' && path[i - 1] === 'origin') return;
    else if (key === 'carrier') words.push('Carrier');
    else if (!SILENT.has(key) || next === undefined) {
      words.push(SECTION_WORDS[key] ?? LIST_WORDS[key] ?? FIELD_WORDS[key] ?? key.charAt(0).toUpperCase() + key.slice(1));
    }
  });
  const keepCase = /^(HTS|FIRMS|SKU|AD\/CVD|Chapter)/;
  return words.map((w, i) => (i === 0 || keepCase.test(w) ? w : w.charAt(0).toLowerCase() + w.slice(1))).join(', ');
}

function issueWords(issue: z.ZodIssue): string {
  if (issue.code === z.ZodIssueCode.custom && issue.path[0] !== undefined) return issue.message;
  const missing =
    (issue.code === z.ZodIssueCode.invalid_type && (issue.received === 'undefined' || issue.received === 'null')) ||
    (issue.code === z.ZodIssueCode.invalid_union && issue.unionErrors.every((u) => u.issues.every((i) => i.code === z.ZodIssueCode.invalid_literal && i.received === undefined))) ||
    (issue.code === z.ZodIssueCode.too_small && issue.type !== 'number' && issue.minimum === 1);
  return `${fieldWords(issue.path)}: ${missing ? 'missing' : issue.message === 'Invalid' ? 'not a valid value' : issue.message}`;
}

/** Why a draft save was refused, for the person typing. */
export function draftSaveMessage(error: z.ZodError): string {
  return `Not saved. ${issueWords(error.issues[0])}`;
}

/**
 * Everything abiDocumentBodySchema would refuse, in words, plus the
 * cross-field rules even while other fields are still missing (zod skips
 * them until the shape is complete).
 */
export function entryDataIssues(body: unknown): Array<{ path: (string | number)[]; message: string }> {
  const parsed = abiDocumentBodyBaseSchema.safeParse(body);
  const shape = parsed.success ? [] : parsed.error.issues.map((i) => ({ path: i.path, message: issueWords(i) }));
  return [...shape, ...entryRuleIssues(body)];
}

// ─── Route payload schemas ──────────────────────────────────────────────

export const createABIDocumentSchema = z.object({
  payload: abiDocumentDraftSchema.default({}),
  manifestQueryId: z.string().uuid().optional(),
  filingId: z.string().uuid().optional(),
});

/** Create and update from the app. The public API keeps the strict create schema: its callers send finished values. */
export const saveABIDocumentSchema = createABIDocumentSchema.extend({ payload: abiDocumentSaveSchema.default({}), ...chosenClient });

export const updateABIDocumentSchema = z.object({
  payload: abiDocumentSaveSchema,
  ...chosenClient,
});

export const listABIDocumentsQuerySchema = z.object({
  /** One status, or several joined with commas. */
  status: z.string()
    .transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(z.enum(['DRAFT', 'SENDING', 'SENT', 'ACCEPTED', 'REJECTED', 'CANCELLED'])).min(1).max(6))
    .optional(),
  mbolNumber: z.string().optional(),
  entryNumber: z.string().optional(),
  /** The ISF the entry was made from. */
  filingId: z.string().uuid().optional(),
  skip: z.coerce.number().int().nonnegative().default(0),
  take: z.coerce.number().int().positive().max(100).default(25),
});

export const deleteABIDocumentParamsSchema = z.object({
  id: z.string().uuid(),
});

// ─── Status enum (mirrors Prisma string values) ─────────────────────────

export const ABI_DOCUMENT_STATUS = [
  'DRAFT',
  'SENDING',
  'SENT',
  'ACCEPTED',
  'REJECTED',
  'CANCELLED',
] as const;

export type ABIDocumentStatus = (typeof ABI_DOCUMENT_STATUS)[number];
