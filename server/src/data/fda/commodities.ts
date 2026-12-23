/**
 * FDA programs, processing codes and product-code industry codes — SG v2.6
 * Table 4-1 ("FDA Commodities, Commodity Sub-Types, and Corresponding
 * Industry Codes", p.18-19). Transcribed for every program, not only the
 * version 1 scope, because a line's industry code must match its program
 * whatever the program (spec R-2, R-3).
 *
 * Table footnotes: programs marked * (DRU, VME, FOO) are "subject to
 * additional rules based on FDA Program/Processing/Product codes" in each
 * chapter's PG02 notes; DRU 804 (Section 804 Importation Program) is
 * limited to a port FDA authorizes (3801, Detroit, at implementation).
 */
import type { CodeEntry, FdaProgramCode } from './types.js';

export interface FdaCommodityRow {
  program: FdaProgramCode;
  programName: string;
  /** Processing codes this row covers; empty for COS ("N/A"). */
  processing: CodeEntry[];
  /** Two-digit industry codes allowed in PG02 positions 1-2, expanded from the table's ranges. */
  industryCodes: string[];
  /** Printed when the table qualifies the codes rather than listing them (DRU PHN). */
  industryNote?: string;
}

/** Expand inclusive two-digit ranges and singles: range('02','05') → 02 03 04 05. */
function range(from: string, to: string): string[] {
  const out: string[] = [];
  for (let n = Number(from); n <= Number(to); n++) out.push(String(n).padStart(2, '0'));
  return out;
}

export const FDA_COMMODITIES: readonly FdaCommodityRow[] = [
  {
    program: 'BIO',
    programName: 'Biologic',
    processing: [
      { code: 'ALG', description: 'Allergenics' },
      { code: 'BLO', description: 'Blood & Blood Products' },
      { code: 'CGT', description: 'Cell and Gene Therapy' },
      { code: 'HCT', description: 'Human Cells & Tissue' },
      { code: 'VAC', description: 'Vaccines' },
      { code: 'XEN', description: 'Xenotransplants' },
      { code: 'BDP', description: 'Blood Derivatives' },
      { code: 'BBA', description: 'Blood Bag with anti-coagulant' },
      { code: 'BLD', description: 'Licensed Devices' },
      { code: 'PVE', description: 'Plasma Volume Expanders' },
    ],
    industryCodes: ['57'],
  },
  {
    program: 'COS',
    programName: 'Cosmetic',
    processing: [],
    industryCodes: ['50', '53'],
  },
  {
    program: 'DRU',
    programName: 'Drug',
    processing: [
      { code: 'PRE', description: 'Prescription' },
      { code: 'OTC', description: 'Over the Counter' },
      { code: 'RND', description: 'Research & Development' },
      { code: 'INV', description: 'Investigational' },
    ],
    industryCodes: ['54', '56', '58', '60', '61', '62', '63', '64', '65', '66'],
  },
  {
    program: 'DRU',
    programName: 'Drug',
    processing: [{ code: 'PHN', description: 'Pharmaceutical Necessities' }],
    industryCodes: ['55'],
    industryNote: '55, various codes could apply',
  },
  {
    program: 'DRU',
    programName: 'Drug',
    processing: [{ code: '804', description: 'Section 804 Importation Program' }],
    industryCodes: ['54', '56', '60', '61', '62', '63', '64', '65', '66'],
  },
  {
    program: 'VME',
    programName: 'Animal Drug or Device',
    processing: [{ code: 'ADR', description: 'Animal Drug' }],
    industryCodes: ['54', '56', '58', '60', '61', '62', '63', '64', '65', '66', '67'],
  },
  {
    program: 'VME',
    programName: 'Animal Drug or Device',
    processing: [{ code: 'ADE', description: 'Animal Device' }],
    industryCodes: ['68'],
  },
  {
    program: 'FOO',
    programName: 'Food',
    processing: [
      { code: 'NSF', description: 'Natural State Food' },
      { code: 'PRO', description: 'Processed Food' },
      { code: 'FEE', description: 'Animal Feed' },
      { code: 'DSU', description: 'Dietary Supplement' },
      { code: 'ADD', description: 'Additives and Colors' },
    ],
    // "02-05, 07, 09, 12-18, 20-42, 45-46, 50, 52, 54, 69, 70, 71 or 72"
    industryCodes: [
      ...range('02', '05'),
      '07',
      '09',
      ...range('12', '18'),
      ...range('20', '42'),
      ...range('45', '46'),
      '50',
      '52',
      '54',
      '69',
      '70',
      '71',
      '72',
    ],
  },
  {
    program: 'FOO',
    programName: 'Food',
    processing: [{ code: 'CCW', description: 'Ceramicware or Food Contact Substance' }],
    industryCodes: ['52'],
  },
  {
    program: 'DEV',
    programName: 'Medical Device',
    processing: [
      { code: 'NED', description: 'Non-Radiation Emitting Device' },
      { code: 'RED', description: 'Radiation-Emitting Device' },
    ],
    industryCodes: range('73', '92'),
  },
  {
    program: 'RAD',
    programName: 'Radiation-Emitting Products',
    processing: [{ code: 'REP', description: 'Non-Medical Radiation-Emitting Product' }],
    industryCodes: range('94', '97'),
  },
  {
    program: 'TOB',
    programName: 'Tobacco',
    processing: [
      { code: 'CSU', description: 'Consumer Use' },
      { code: 'FFM', description: 'For further manufacturing' },
      { code: 'INV', description: 'Investigational' },
    ],
    industryCodes: ['98'],
  },
];

/**
 * Industry codes Table 4-1 allows for a program and processing code, or
 * undefined when the pair is not in the table. COS has no processing code.
 */
export function allowedIndustryCodes(program: string, processing: string | undefined): string[] | undefined {
  const row = FDA_COMMODITIES.find(
    (r) =>
      r.program === program &&
      (r.processing.length === 0 ? !processing : r.processing.some((p) => p.code === processing))
  );
  return row?.industryCodes;
}
