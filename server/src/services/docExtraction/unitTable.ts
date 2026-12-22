/**
 * Document extraction: the units a printed unit may be normalised to. No
 * imports, so the review screen's tests can hold this against the wizard's
 * own unit lists (src/lib/isfUnits.ts).
 */

/** Printed form (folded: lower case, no punctuation) to the wizard's quantity unit. Anything else has no equivalent. */
export const QUANTITY_UNITS: Record<string, string> = {
  ctn: 'CTN', ctns: 'CTN', carton: 'CTN', cartons: 'CTN',
  pcs: 'PCS', pc: 'PCS', piece: 'PCS', pieces: 'PCS',
  pkg: 'PKG', pkgs: 'PKG', package: 'PKG', packages: 'PKG',
  plt: 'PLT', plts: 'PLT', pallet: 'PLT', pallets: 'PLT',
  bx: 'BX', box: 'BX', boxes: 'BX',
  ea: 'EA', each: 'EA',
};

/** The weight units the ISF takes: kilograms and pounds. */
export const WEIGHT_UNIT_CODES = ['K', 'L'] as const;
