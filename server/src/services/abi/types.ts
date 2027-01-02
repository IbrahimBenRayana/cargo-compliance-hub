/**
 * ABI wire types — CBP Entry Summary 7501 + Cargo Release 3461.
 *
 * Phase 0.4 arrow-flip (see docs/abi-engine/MIGRATION_PLAN.md): this module
 * now OWNS the ABI payload/response types. They were born in
 * services/customscity.ts under CC-prefixed names; the shapes still match
 * the CustomsCity ABI API examples verbatim, but the declarations live here
 * under neutral names so a native CATAIR engine can implement the same
 * contract. The legacy CC-prefixed names remain as type aliases in the
 * services/customscity.ts barrel for existing importers.
 */

import type { PgaDeclaration } from '../pga/types.js';

// ── ABI Document Types (CBP Entry Summary 7501 + Cargo Release 3461) ──
// Field names match the official CustomsCity ABI API examples verbatim.
// Dates are YYYYMMDD strings per the published ABI schema (not integers
// like ISF — confirmed against the user-supplied example payload).

export interface AbiDates {
  entryDate: string;
  importDate: string;
  arrivalDate: string;
}

export interface AbiLocation {
  portOfEntry: string;
  destinationStateUS: string;
}

export interface AbiIOR {
  number: string;
  name: string;
  /** 19 CFR 141.22: IOR (or principal, when the broker acts as IOR) meets 19 CFR 110.2. */
  usImporterOfRecord?: boolean;
  /** The broker files as IOR on behalf of a principal on the power of attorney. */
  brokerActingAsIor?: boolean;
  /** Principal's SSN/IRS/CBP-assigned number; needed when a non-CTPAT broker acts as IOR. */
  principalOnPoa?: string;
  /** The importer's (or, with the broker as IOR, the principal's) CTPAT validation, as the user stated it. Never sent to CBP. */
  ctpatStatus?: 'VALIDATED' | 'CERTIFIED' | 'NONE' | 'UNKNOWN';
  /** Wizard attestation next to a U.S. declaration; stamped server-side. */
  usIorAttested?: boolean;
}

export interface AbiBond {
  type: string;
  suretyCode: string;
  taxId: string;
  /** Single transaction bond (type 9) amount, whole dollars. */
  stbAmount?: number;
}

export interface AbiPayment {
  typeCode: number;
  /** Statement payments (types 2-8) only. */
  preliminaryStatementDate?: string;
  /** MM; periodic monthly statements (types 6-8) only. */
  periodicStatementMonth?: string;
  /** The statement client branch CBP approved at the port; statement types only. */
  statementBranch?: string;
}

export interface AbiConsignee {
  name: string;
  taxId: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface AbiBill {
  type: string;           // "M" master, "H" house
  mBOL: string;
  hBOL: string;           // required by CC; for master-only set hBOL = mBOL
  groupBOL: 'Y' | 'N';
  /** SCAC of the company that issued the master bill, when it is not the carrier. Native engine only. */
  issuerCode?: string;
  /** SCAC of the company that issued the house bill. Native engine only. */
  houseIssuerCode?: string;
}

export interface AbiCarrier {
  code: string;           // SCAC
  /** Conveyance name, vessel entries. Native engine only. */
  vesselName?: string;
}

export interface AbiPorts {
  portOfUnlading: string;
  /** 5-digit Schedule K foreign port where the cargo was laden; vessel entries. */
  foreignPortOfLading?: string;
}

export interface AbiParty {
  type: 'manufacturer' | 'seller' | 'buyer' | 'shipTo';
  loadFrom?: string;      // shipTo shortcut, e.g. "buyer"
  taxId?: string;
  name?: string;
  address?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  telephone?: string;
  email?: string;
  pointOfContact?: string;
}

export interface AbiItemValues {
  currency: string;
  /** Not used for CBP; see services/cbp/currency.ts. */
  exchangeRate?: number;
  totalValueOfGoods: number;
}

export interface AbiItemWeight {
  gross: string;
  uom: string;            // "K" kg, "L" lb
}

export interface AbiItem {
  sku: string;
  htsNumber: string;
  /** Chapter 99 numbers claimed on this line (Section 301, 232, NT52 and
   *  other programs), 8 digits each; native engine only (CC cannot carry them). */
  additionalHtsNumbers?: string[];
  /** Trade agreement / special program claimed for this line (AE Table 8), e.g. 'S' for USMCA. */
  spiClaimCode?: string;
  /** AD/CVD cases on this line (entry type 03), at most two. */
  adCvdCases?: AbiAdCvdCase[];
  description: string;
  origin: { country: string };
  values: AbiItemValues;
  /** In the tariff's first reporting unit; a unit code may follow ("500 KG"). */
  quantity1: string;
  /** For a tariff with two reporting units; native engine only. */
  quantity2?: string;
  weight: AbiItemWeight;
  /** Freight, insurance and other costs without duty, whole U.S. dollars; native engine only. */
  chargesUsd?: number;
  aluminumPercentage?: number;
  steelPercentage?: number;
  copperPercentage?: number;
  cottonFeeExemption?: 'Y' | 'N';
  autoPartsExemption?: 'Y' | 'N';
  otherThanCompletedKitchenParts?: 'Y' | 'N';
  informationalMaterialsExemption?: 'Y' | 'N';
  religiousPurposes?: 'Y' | 'N';
  agriculturalExemption?: 'Y' | 'N';
  semiConductorExemption?: number | null;
  parties: AbiParty[];
  /** Agency (PGA) declarations for this line, native engine only (docs/specs/fda-pga.md). */
  pga?: PgaDeclaration[];
}

/** An antidumping (A-) or countervailing (C-) duty case on a line. */
export interface AbiAdCvdCase {
  /** Commerce case number, e.g. 'A-570-967-000' (hyphens optional). */
  caseNumber: string;
  /** B = bonded, C = cash deposit. */
  bondOrCash: 'B' | 'C';
  /** A = ad valorem percent of the line value; S = specific dollars per unit. */
  rateType: 'A' | 'S';
  /** Deposit rate: percent (ad valorem) or dollars per unit (specific). */
  rate: number;
  /** Quantity in the case's unit; specific rates only. */
  quantity?: number;
}

export interface AbiInvoice {
  purchaseOrder: string;
  invoiceNumber: string;
  exportDate: string;
  relatedParties: 'Y' | 'N';
  countryOfExport: string;
  currency: string;
  /** Not used for CBP; see services/cbp/currency.ts. */
  exchangeRate?: number;
  items: AbiItem[];
}

export interface AbiManifest {
  bill: AbiBill;
  carrier: AbiCarrier;
  ports: AbiPorts;
  quantity: string;
  quantityUOM: string;
  invoices: AbiInvoice[];
}

/** ABI document body — the object inside `body: [<this>]`. */
export interface AbiDocumentBody {
  /** 01 consumption, 03 consumption with AD/CVD, 11 informal, 86 (suspended). */
  entryType: '01' | '03' | '11' | '86';
  modeOfTransport: string;          // "11" vessel containerized, "40" air, "41" air containerized
  entryNumber: string;              // filer-assigned; hyphens auto-stripped by CC
  dates: AbiDates;
  location: AbiLocation;
  ior: AbiIOR;
  bond: AbiBond;
  payment: AbiPayment;
  firms: string;
  entryConsignee: AbiConsignee;
  manifest: AbiManifest[];
}

/** POST /api/abi/documents request envelope. */
export interface AbiCreatePayload {
  type: 'abi';
  version: string;                  // "2.1"
  body: AbiDocumentBody[];
}

/** GET /api/abi/documents response envelope. */
export interface AbiListResponse {
  type: 'abi';
  version: string;
  body: AbiDocumentBody[];
}

/** Query params for GET /api/abi/documents. */
export interface AbiListParams {
  dateFrom: string;                 // YYYY-MM-DD
  dateTo: string;                   // YYYY-MM-DD
  entryType: '01' | '11' | '86';
  skip?: number;
  status?: 'ACCEPTED' | 'CANCELLED' | 'DRAFT' | 'REJECTED' | 'SENT' | 'SENDING';
  houseBOLNumber?: string[];
  masterBOLNumber?: string[];
  entryNumber?: string[];
}

/** Query params for DELETE /api/abi/documents (exactly one of these). */
export interface AbiDeleteParams {
  entryNumber?: string;
  mbolNumber?: string;
}

/**
 * POST /api/abi/send request body.
 * `action` controls which filings are transmitted (Add/Replace/Cancel/...)
 * — Phase 1 only uses 'add' + application 'entry-summary-cargo-release'.
 */
export interface AbiSendPayload {
  type: 'abi';
  action:
    | 'add'
    | 'add-entry-summary'
    | 'add-cargo-release'
    | 'replace'
    | 'replace-entry-summary'
    | 'replace-cargo-release'
    | 'replace-cargo-release-pga'
    | 'replace-pga'
    | 'update-cargo-release'
    | 'cancel-entry-summary'
    | 'cancel-cargo-release';
  application: 'entry-summary-cargo-release' | 'entry-summary' | 'cargo-release' | 'pga';
  MBOLNumber: string;
  entryNumber: string[];
}

