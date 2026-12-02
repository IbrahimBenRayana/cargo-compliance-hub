/**
 * A country read from a document is stored as a code. The wizard's country
 * field must be able to show every code the server may hand it.
 */
import { describe, expect, it } from 'vitest';
import { ISO_COUNTRY_CODES } from '../../../../server/src/services/docExtraction/isoCountries';
import { COUNTRIES } from '@/data/geo';

describe('country codes from documents', () => {
  it('are all countries the wizard can select', () => {
    const selectable = new Set(COUNTRIES.map((c) => c.value));
    expect(ISO_COUNTRY_CODES.filter((code) => !selectable.has(code))).toEqual([]);
  });
});
