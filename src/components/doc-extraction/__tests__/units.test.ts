/**
 * A unit read from a document is stored as a code. The wizard's unit fields
 * must be able to show every code the server may hand them, and every unit
 * the wizard offers must be one the server can read.
 */
import { describe, expect, it } from 'vitest';
import { QUANTITY_UNITS, WEIGHT_UNIT_CODES } from '../../../../server/src/services/docExtraction/unitTable';
import { QUANTITY_UOMS, WEIGHT_UOMS } from '@/lib/isfUnits';

describe('units from documents', () => {
  const offered = QUANTITY_UOMS.map((u) => u.value);

  it('are all units the wizard can select', () => {
    expect([...new Set(Object.values(QUANTITY_UNITS))].filter((code) => !offered.includes(code))).toEqual([]);
    expect([...WEIGHT_UNIT_CODES].sort()).toEqual(WEIGHT_UOMS.map((u) => u.value).sort());
  });

  it('cover every unit the wizard offers, by its code and by the word on its label', () => {
    for (const { value, label } of QUANTITY_UOMS) {
      expect(QUANTITY_UNITS[value.toLowerCase()], value).toBe(value);
      const word = label.split('—')[1].trim().toLowerCase();
      expect(QUANTITY_UNITS[word], label).toBe(value);
    }
  });
});
