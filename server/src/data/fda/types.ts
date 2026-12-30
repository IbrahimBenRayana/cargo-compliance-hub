/**
 * Shapes for the FDA rule tables transcribed from the FDA Supplemental
 * Guide (SG) v2.6, March 10 2026 (docs/abi-engine/specs/pga/
 * fda-supplemental-guide-v2.6.pdf) and FDA's "Affirmations of Compliance
 * for ACE" (October 14 2026). See docs/specs/fda-pga.md, rules R-2 to R-6.
 *
 * These files hold data only. The checks that use them live in
 * services/pga/fda/check.ts (task 4). Every table carries the SG table it
 * came from in `source`, so a reviewer can open the guide at that table.
 */

/** FDA program codes (SG Table 4-1). `FDA` is used only when disclaiming. */
export type FdaProgramCode = 'BIO' | 'COS' | 'DEV' | 'DRU' | 'FOO' | 'RAD' | 'TOB' | 'VME';

/** PGA Message Set record ids an FDA line can carry. */
export type PgRecordId =
  | 'PG01'
  | 'PG02'
  | 'PG04'
  | 'PG06'
  | 'PG07'
  | 'PG10'
  | 'PG13'
  | 'PG14'
  | 'PG19'
  | 'PG20'
  | 'PG21'
  | 'PG23'
  | 'PG24'
  | 'PG25'
  | 'PG26'
  | 'PG27'
  | 'PG28'
  | 'PG30'
  | 'PG55'
  | 'PG60'
  | 'PG00';

/**
 * One SG chapter's rule set. Food is two chapters: Prior Notice carried in
 * the entry (SG chapter 9) and non-PN food or PN already met (chapter 10).
 * Version 1 covers COS, FOO_PN, FOO_NON_PN, DEV and RAD (spec Q1).
 */
export type FdaScenarioId = 'COS' | 'FOO_PN' | 'FOO_NON_PN' | 'DEV' | 'RAD';

/** A code with FDA's description, as printed in the SG table. */
export interface CodeEntry {
  code: string;
  description: string;
}

/** Records for a scenario, from the chapter's "PGA Records" table and each record's status line. */
export interface RecordRules {
  mandatory: PgRecordId[];
  conditional: PgRecordId[];
  optional: PgRecordId[];
  /** e.g. 'SG Table 6-2 and sections 6.2-6.20'. */
  source: string;
}

/** One intended use code allowed for a scenario. */
export interface IntendedUseEntry {
  /** Appendix R code exactly as printed, e.g. '081.006'. */
  code: string;
  /** FDA's description ("FDA Import Scenario") from the SG table. */
  description: string;
}

/**
 * Intended use rules for a set of processing codes in a scenario. A
 * scenario has one rule per distinct requirement (food: NSF/PRO/FEE/ADD/DSU
 * optional with three codes; CCW required with its own codes).
 */
export interface IntendedUseRule {
  /** Processing codes this rule covers; empty when the program has none (COS). */
  processing: string[];
  /** True when the PG01 intended use code is mandatory (unless disclaimed). */
  required: boolean;
  /**
   * True when the chapter's PG01 notes let the filer send `UNK` in lieu of
   * an intended use code after consulting the importer. FDA prints UNK in
   * no code table; the line usually goes to manual review, so the check
   * accepts it with a warning (spec R-4). UNK is therefore never in `codes`.
   */
  unkAllowed: boolean;
  codes: IntendedUseEntry[];
  /** SG table(s) and notes, e.g. 'SG Table 10-4; Table 10-3 notes 3-5'. */
  source: string;
}

/** An entity role (PG19) in a scenario, with the SG's condition text where it has one. */
export interface RoleEntry extends CodeEntry {
  /** Condition or note printed with the role, verbatim or closely summarized. */
  condition?: string;
}

export interface EntityRoleRules {
  mandatory: RoleEntry[];
  /**
   * Groups where exactly one role must be sent (FOO_PN: one of MF, FDC,
   * DFI; SG Table 9-14 note). Roles listed here are not repeated in
   * `mandatory`.
   */
  exactlyOneOf: RoleEntry[][];
  conditional: RoleEntry[];
  optional: RoleEntry[];
  /** PG19 entity identification codes the scenario accepts, e.g. 16 DUNS, 47 FEI. */
  identificationCodes: CodeEntry[];
  source: string;
}

/** An AoC (PG23) code in a scenario's table. */
export interface AocUse extends CodeEntry {
  /** When the SG says the code applies or is required, verbatim or closely summarized. */
  condition?: string;
}

export interface AocRules {
  /** Codes the SG lists as conditional (required when their condition holds). */
  conditional: AocUse[];
  optional: AocUse[];
  source: string;
}

export interface FdaScenarioRules {
  id: FdaScenarioId;
  program: FdaProgramCode;
  /** SG v2.6 chapter number. */
  sgChapter: number;
  /** Processing codes allowed in PG01 for this scenario (empty for COS). */
  processingCodes: CodeEntry[];
  records: RecordRules;
  intendedUse: IntendedUseRule[];
  entityRoles: EntityRoleRules;
  aoc: AocRules;
}

/** One code from FDA's master AoC list. */
export interface AocDefinition extends CodeEntry {
  /** FDA's "Qualifier Required?" column. */
  qualifierRequired: boolean;
}
