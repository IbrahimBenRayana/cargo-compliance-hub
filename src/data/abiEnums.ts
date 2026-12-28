/**
 * ABI Entry Summary 7501 — shared enum/constant data.
 *
 * Dropdown option sources for the ABI wizard. Port lookups are NOT duplicated
 * here — use `ENTRY_PORTS` from `./schedule-d-ports` for port fields.
 *
 * Color tokens follow the app's Tailwind convention used in
 * `src/components/StatusBadge.tsx` (slate / blue / emerald / red / amber).
 */

import type { AbiDocumentStatus } from '../api/client';

export interface EnumOption<T extends string = string> {
  value: T;
  label: string;
}

export interface StatusOption {
  value: AbiDocumentStatus;
  label: string;
  /** Semantic color name (consumers map this to Tailwind classes). */
  color: 'slate' | 'amber' | 'blue' | 'emerald' | 'red' | 'muted';
  /** Pre-composed Tailwind badge classes mirroring StatusBadge.tsx. */
  className: string;
  dot: string;
}

export const ABI_DOCUMENT_STATUSES: StatusOption[] = [
  {
    value: 'DRAFT',
    label: 'Draft',
    color: 'slate',
    dot: 'bg-slate-400',
    className:
      'bg-slate-400/10 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700/40',
  },
  {
    value: 'SENDING',
    label: 'Sending',
    color: 'amber',
    dot: 'bg-amber-500',
    className:
      'bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800/50',
  },
  {
    value: 'SENT',
    label: 'Sent',
    color: 'blue',
    dot: 'bg-blue-500',
    className:
      'bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800/50',
  },
  {
    value: 'ACCEPTED',
    label: 'Accepted',
    color: 'emerald',
    dot: 'bg-emerald-500',
    className:
      'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/50',
  },
  {
    value: 'REJECTED',
    label: 'Rejected',
    color: 'red',
    dot: 'bg-red-500',
    className:
      'bg-red-500/10 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800/50',
  },
  {
    value: 'CANCELLED',
    label: 'Cancelled',
    color: 'muted',
    dot: 'bg-slate-300',
    className:
      'bg-slate-400/8 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700/30',
  },
];

/** Quick lookup for a status badge config. */
export const ABI_DOCUMENT_STATUS_MAP: Record<AbiDocumentStatus, StatusOption> =
  ABI_DOCUMENT_STATUSES.reduce(
    (acc, s) => {
      acc[s.value] = s;
      return acc;
    },
    {} as Record<AbiDocumentStatus, StatusOption>,
  );

// ─── Entry Types ──────────────────────────────────────────────────────────
// 86 (de minimis) is listed but disabled: CBP suspended it on 2025-08-29 and
// made the suspension indefinite on 2026-06-24.
export const ENTRY_TYPES: EnumOption[] = [
  { value: '01', label: 'Consumption Entry (Formal)' },
  { value: '03', label: 'Consumption Entry with AD/CVD (03)' },
  { value: '11', label: 'Informal Entry (11), up to $2,500' },
  { value: '86', label: 'De Minimis (Type 86), suspended by CBP' },
];

// ─── CBP Modes of Transportation (CATAIR AE Table 3, ESF-215) ───────────────
// Mirrors server/src/abi-engine/ae/tables.ts MOT_CODES; the code is
// transmitted as-is, so labels must match CBP exactly.
export const MODES_OF_TRANSPORT: EnumOption[] = [
  { value: '10', label: '10 — Vessel, non-containerized' },
  { value: '11', label: '11 — Vessel, containerized' },
  { value: '12', label: '12 — Border water borne' },
  { value: '20', label: '20 — Rail, non-containerized' },
  { value: '21', label: '21 — Rail, containerized' },
  { value: '30', label: '30 — Truck, non-containerized' },
  { value: '31', label: '31 — Truck, containerized' },
  { value: '32', label: '32 — Auto' },
  { value: '33', label: '33 — Pedestrian' },
  { value: '34', label: '34 — Road, other' },
  { value: '40', label: '40 — Air, non-containerized' },
  { value: '41', label: '41 — Air, containerized' },
  { value: '50', label: '50 — Mail' },
  { value: '60', label: '60 — Passenger, hand carried' },
  { value: '70', label: '70 — Fixed transport (pipeline, power)' },
];

// ─── Bond Types ────────────────────────────────────────────────────────────
export const BOND_TYPES: EnumOption[] = [
  { value: '8', label: '8 — Continuous' },
  { value: '9', label: '9 — Single Transaction' },
];

// ─── ABI Payment Type Codes (CATAIR AE 10-record, ESF-31) ──────────────────
// 2/3/5 batch into the daily statement and 6/7/8 into the periodic monthly
// statement (by filer, full IOR number, IOR without suffix respectively).
export const PAYMENT_TYPE_CODES: EnumOption[] = [
  { value: '1', label: '1 — Individual payment' },
  { value: '2', label: '2 — Daily statement, by filer' },
  { value: '3', label: '3 — Daily statement, by importer of record' },
  { value: '5', label: '5 — Daily statement, by importer (no suffix)' },
  { value: '6', label: '6 — Periodic monthly statement, by filer' },
  { value: '7', label: '7 — Periodic monthly statement, by importer of record' },
  { value: '8', label: '8 — Periodic monthly statement, by importer (no suffix)' },
];

// Periodic monthly statement month (payment types 6-8), MM.
export const STATEMENT_MONTHS: EnumOption[] = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
].map((name, i) => ({ value: String(i + 1).padStart(2, '0'), label: `${String(i + 1).padStart(2, '0')} — ${name}` }));

// ─── Trade Agreement / Special Program Claims (CATAIR AE Table 8) ──────────
// Mirrors server/src/abi-engine/refdata/spiCodes.ts. Expired programs (NAFTA
// CA/MX, ATPA J/J+) are left out; a '#' code adds the FTA MPF exemption.
export const SPI_CLAIM_CODES: EnumOption[] = [
  { value: 'S', label: 'S — USMCA' },
  { value: 'S+', label: 'S+ — USMCA, qualifying commodities' },
  { value: 'A', label: 'A — GSP' },
  { value: 'AU', label: 'AU — Australia FTA' },
  { value: 'BH', label: 'BH — Bahrain FTA' },
  { value: 'CL', label: 'CL — Chile FTA' },
  { value: 'CO', label: 'CO — Colombia TPA' },
  { value: 'IL', label: 'IL — Israel FTA' },
  { value: 'JO', label: 'JO — Jordan FTA' },
  { value: 'JP', label: 'JP — U.S.-Japan Trade Agreement' },
  { value: 'KR', label: 'KR — Korea FTA' },
  { value: 'MA', label: 'MA — Morocco FTA' },
  { value: 'OM', label: 'OM — Oman FTA' },
  { value: 'P', label: 'P — CAFTA-DR, originating' },
  { value: 'P+', label: 'P+ — CAFTA-DR, qualifying' },
  { value: 'PA', label: 'PA — Panama TPA' },
  { value: 'PE', label: 'PE — Peru TPA' },
  { value: 'SG', label: 'SG — Singapore FTA' },
  { value: 'D', label: 'D — AGOA' },
  { value: 'E', label: 'E — Caribbean Basin Initiative (CBERA)' },
  { value: 'R', label: 'R — Caribbean Basin Trade Partnership Act' },
  { value: 'N', label: 'N — West Bank, Gaza, QIZ or Israel' },
  { value: 'NP', label: 'NP — Nepal Preference Program' },
  { value: 'W', label: 'W — Puerto Rico goods advanced in a CBERA country' },
  { value: 'Y', label: 'Y — U.S. insular possession' },
  { value: 'Z', label: 'Z — Freely Associated States' },
  { value: 'B', label: 'B — Automotive Products Trade Act' },
  { value: 'B#', label: 'B# — Automotive Products Trade Act + FTA MPF exemption' },
  { value: 'C', label: 'C — Civil aircraft' },
  { value: 'C#', label: 'C# — Civil aircraft + FTA MPF exemption' },
  { value: 'K', label: 'K — Pharmaceutical products' },
  { value: 'K#', label: 'K# — Pharmaceutical products + FTA MPF exemption' },
  { value: 'L', label: 'L — Intermediate chemicals for dyes' },
  { value: 'L#', label: 'L# — Intermediate chemicals for dyes + FTA MPF exemption' },
];

// ─── Bill of Lading Types ──────────────────────────────────────────────────
export const BILL_TYPES: EnumOption<'M' | 'H'>[] = [
  { value: 'M', label: 'Master' },
  { value: 'H', label: 'House' },
];

// ─── Weight UOM ────────────────────────────────────────────────────────────
export const WEIGHT_UOM: EnumOption<'K' | 'L'>[] = [
  { value: 'K', label: 'Kilograms' },
  { value: 'L', label: 'Pounds' },
];

// ─── Quantity UOM (common CBP codes) ───────────────────────────────────────
// The bill's manifested quantity (22-record). Codes and names are CBP's own
// (ACE Appendix B, Units of Measure): CTN there is a content ton, not a carton.
export const QUANTITY_UOM: EnumOption[] = [
  { value: 'PCS', label: 'PCS — Pieces' },
  { value: 'CT', label: 'CT — Carton' },
  { value: 'BX', label: 'BX — Box' },
  { value: 'CS', label: 'CS — Case' },
  { value: 'CR', label: 'CR — Crate' },
  { value: 'PKG', label: 'PKG — Package' },
  { value: 'PK', label: 'PK — Pack' },
  { value: 'PAL', label: 'PAL — Pallet' },
  { value: 'DR', label: 'DR — Drum' },
  { value: 'BA', label: 'BA — Barrel' },
  { value: 'BG', label: 'BG — Bag' },
  { value: 'SA', label: 'SA — Sack' },
  { value: 'RO', label: 'RO — Roll' },
  { value: 'RL', label: 'RL — Reel' },
  { value: 'BE', label: 'BE — Bundle' },
  { value: 'BL', label: 'BL — Bale, compressed' },
  { value: 'BN', label: 'BN — Bale, noncompressed' },
  { value: 'CL', label: 'CL — Coil' },
  { value: 'CON', label: 'CON — Container' },
  { value: 'PL', label: 'PL — Pail' },
  { value: 'VL', label: 'VL — Bulk liquid' },
  { value: 'KIT', label: 'KIT — Kit' },
  { value: 'NO', label: 'NO — Number' },
  { value: 'DOZ', label: 'DOZ — Dozen' },
];

// ─── Yes / No ──────────────────────────────────────────────────────────────
export const YES_NO: EnumOption<'Y' | 'N'>[] = [
  { value: 'Y', label: 'Yes' },
  { value: 'N', label: 'No' },
];

// ─── Party Types ───────────────────────────────────────────────────────────
export type PartyType = 'manufacturer' | 'seller' | 'buyer' | 'shipTo';

export const PARTY_TYPES: EnumOption<PartyType>[] = [
  { value: 'manufacturer', label: 'Manufacturer' },
  { value: 'seller', label: 'Seller' },
  { value: 'buyer', label: 'Buyer' },
  { value: 'shipTo', label: 'Ship To' },
];
