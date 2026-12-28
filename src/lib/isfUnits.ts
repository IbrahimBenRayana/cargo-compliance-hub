/**
 * The units the ISF wizard offers for a cargo line. Document extraction
 * normalises printed units to these codes on the server; a test holds the two
 * lists together (src/components/doc-extraction/__tests__/units.test.ts).
 */
export const WEIGHT_UOMS = [
  { value: 'K', label: 'KG — Kilograms' },
  { value: 'L', label: 'LBS — Pounds' },
];

export const QUANTITY_UOMS = [
  { value: 'PKG', label: 'PKG — Packages' },
  { value: 'PCS', label: 'PCS — Pieces' },
  { value: 'CTN', label: 'CTN — Cartons' },
  { value: 'PLT', label: 'PLT — Pallets' },
  { value: 'BX', label: 'BX — Boxes' },
  { value: 'EA', label: 'EA — Each' },
];
