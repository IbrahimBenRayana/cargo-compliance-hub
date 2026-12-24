/** A delete is the 10-record alone (Entry Summary Create/Update): it needs the entry's identity and nothing else. */
import { describe, it, expect } from 'vitest';
import { entryDeleteInput } from '../payload/deleteInput.js';
import { migrateV1ToV2 } from '../payload/migrateV1.js';
import { toAeEntrySummaryInput } from '../payload/toAeInput.js';
import { buildEntrySummary } from '../ae/builder.js';
import { RecordCodecError } from '../records/codec.js';
import { entryBody } from '../../services/__tests__/fixtures/entryBody.js';

const wire = (body: unknown) => buildEntrySummary(entryDeleteInput(body as never));

describe('entryDeleteInput', () => {
  it('sends the same bytes as the certified path', () => {
    const certified = buildEntrySummary(toAeEntrySummaryInput(migrateV1ToV2(entryBody()), 'D'));
    expect(certified).toHaveLength(1);
    expect(wire(entryBody())).toEqual(certified);
  });
  it('does not read the rest of a half-typed entry', () => {
    const { entryNumber, entryType, location } = entryBody();
    expect(wire({ entryNumber, entryType, location, manifest: [{ quantity: 'x' }], payment: {} })).toEqual(wire(entryBody()));
    expect(wire({ entryNumber, entryType, location })).toEqual(wire(entryBody()));
  });
  it.each([
    ['entry number', { entryNumber: '12' }],
    ['port', { location: {} }],
    ['entry type', { entryType: undefined }],
  ])('refuses without the %s', (_l, patch) => {
    expect(() => wire({ ...entryBody(), ...patch })).toThrow(RecordCodecError);
  });
});
