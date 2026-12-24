/**
 * Consignee number on an entry: the formats CBP lists for the 11-Record
 * (Entry Summary Create/Update usage note f, ESF-144) are accepted by the
 * schema and reach columns 15-26 of the wire as typed, space filled.
 */
import { describe, it, expect } from 'vitest';
import { abiDocumentBodySchema } from '../../schemas/abiDocument.js';
import { migrateV1ToV2 } from '../../abi-engine/payload/migrateV1.js';
import { enrichWithDuty, StaticRateSource } from '../../abi-engine/duty/engine.js';
import { toAeEntrySummaryInput } from '../../abi-engine/payload/toAeInput.js';
import { buildEntrySummary } from '../../abi-engine/ae/builder.js';
import { entryBody } from './fixtures/entryBody.js';

const withConsignee = (taxId: string) => {
  const b = entryBody();
  return { ...b, entryConsignee: { ...b.entryConsignee, taxId } };
};
const RATES = new StaticRateSource({ '8507600030': '3.4%' });

describe('consignee number', () => {
  it.each([
    ['an EIN with no suffix', '12-3456789', '12-3456789  '],
    ['an EIN with a suffix', '12-345678900', '12-345678900'],
    ['an EIN with a letter suffix', '12-3456789AB', '12-3456789AB'],
    ['an SSN', '123-45-6789', '123-45-6789 '],
    ['a CBP-assigned number', '261303-12345', '261303-12345'],
  ])('accepts %s and writes it to the 11-Record', async (_label, taxId, wire) => {
    const parsed = abiDocumentBodySchema.safeParse(withConsignee(taxId));
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    const priced = await enrichWithDuty(migrateV1ToV2(withConsignee(taxId)), RATES, { applicabilityDate: '20260820' });
    const record11 = buildEntrySummary(toAeEntrySummaryInput(priced, 'A')).find((l) => l.startsWith('11'))!;
    expect(record11.slice(14, 26)).toBe(wire);
  });

  it.each(['123456789', '12-345678', '12-3456789A', 'AB-123456789', 'ABCDEF-12345', '12-3456789 '])(
    'refuses %j with an example that is itself accepted',
    (taxId) => {
      const parsed = abiDocumentBodySchema.safeParse(withConsignee(taxId));
      expect(parsed.success).toBe(false);
      const message = parsed.error!.issues[0].message;
      const examples = message.match(/\d[\dA-Z]*-[\dA-Z-]+/g)!;
      expect(examples.length).toBeGreaterThanOrEqual(3);
      for (const e of examples) expect(abiDocumentBodySchema.safeParse(withConsignee(e)).success).toBe(true);
    },
  );
});
