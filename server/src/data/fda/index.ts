/**
 * FDA rule tables for the PGA engine's FDA adapter (docs/specs/fda-pga.md,
 * task 2). Data only; services/pga/fda/check.ts applies it (task 4).
 *
 * Sources, all public:
 *  - FDA Supplemental Guide v2.6, March 10 2026
 *    (docs/abi-engine/specs/pga/fda-supplemental-guide-v2.6.pdf)
 *  - FDA "Affirmations of Compliance for the Automated Commercial
 *    Environment", October 14 2026 (fda.gov/media/195908/download)
 *
 * When FDA publishes a new SG version, re-check every table against it and
 * bump FDA_SG_VERSION; the tests in __tests__ pin values read from v2.6.
 */
import type { FdaProgramCode, FdaScenarioRules } from './types.js';
import { COS_RULES } from './cosmetics.js';
import { FOO_PN_RULES } from './foodPriorNotice.js';
import { FOO_NON_PN_RULES } from './foodNonPn.js';
import { DEV_RULES } from './devices.js';
import { RAD_RULES } from './radiation.js';

export const FDA_SG_VERSION = '2.6';
export const FDA_AOC_LIST_DATE = '2026-10-14';

/** Version 1 scenarios (spec Q1). Drugs, animal drugs and devices, biologics and tobacco come later. */
export const FDA_SCENARIOS: readonly FdaScenarioRules[] = [COS_RULES, FOO_PN_RULES, FOO_NON_PN_RULES, DEV_RULES, RAD_RULES];

/**
 * The scenario whose rules apply to a line: food with Prior Notice in the
 * entry follows SG chapter 9; other food (no PN, PN filed separately, CCW)
 * chapter 10. Undefined for a program outside version 1.
 */
export function scenarioFor(
  program: FdaProgramCode | string,
  opts: { priorNoticeInEntry: boolean }
): FdaScenarioRules | undefined {
  if (program === 'FOO') return opts.priorNoticeInEntry ? FOO_PN_RULES : FOO_NON_PN_RULES;
  return FDA_SCENARIOS.find((s) => s.program === program && s.id === program);
}

export * from './types.js';
export { FDA_COMMODITIES, allowedIndustryCodes } from './commodities.js';
export { FDA_PRODUCT_CODE_PATTERN, parseFdaProductCode, isPriorNoticeProduct, type FdaProductCodeParts } from './productCode.js';
export { FDA_AOC_CODES, isKnownAocCode } from './aocCodes.js';
export { FDA_INDUSTRY_NAMES } from './industries.js';
export { FDA_FOOD_BASE_UNITS, FDA_FOOD_CONTAINER_UNITS } from './foodUnits.js';
