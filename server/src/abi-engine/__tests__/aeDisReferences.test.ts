/** Documents named on a correction of the release: SE13 and SE20 of the entry summary (ESF-21, ESF-41, ESF-56). */
import { describe, expect, it } from 'vitest';
import { buildEntrySummary, type AeEntrySummaryInput } from '../ae/builder.js';
import { parseAbiPayloadV2 } from '../payload/schemaV2.js';
import { toAeEntrySummaryInput } from '../payload/toAeInput.js';
import { TYPE01_PAYLOAD_V2 } from './fixtures/type01PayloadV2.js';

const correction = (disReferences?: string[], over: Partial<AeEntrySummaryInput> = {}): AeEntrySummaryInput => ({
  ...toAeEntrySummaryInput(parseAbiPayloadV2(TYPE01_PAYLOAD_V2)), action: 'R', cargoReleaseCertification: true,
  cargoEntities: [{ code: 'BY', identifier: { qualifier: 'EI', value: '12-3456789XX' } }], certifyContact: { name: 'JO SMITH', phone: '2025550100', disReferences }, ...over,
});

describe('a correction that names documents', () => {
  it('says there are some, and gives each reference after the header and before the parties', () => {
    const plain = buildEntrySummary(correction());
    const lines = buildEntrySummary(correction(['MCL1', 'MCL2']));
    const at = lines.findIndex((l) => l.startsWith('SE20'));
    expect(lines.slice(at, at + 2)).toEqual([`SE20DIS${'MCL1'.padEnd(73)}`, `SE20DIS${'MCL2'.padEnd(73)}`]);
    expect(lines[at + 2].slice(0, 4)).toBe('SE30');
    expect(lines.find((l) => l.startsWith('SE13'))).toBe(`SE13${'JO SMITH'.padEnd(40)}${'2025550100'.padEnd(15)}1${' '.repeat(20)}`);
    // Nothing else changes, and without documents nothing does.
    expect(lines.filter((l) => !l.startsWith('SE20')).map((l) => (l.startsWith('SE13') ? `${l.slice(0, 59)} ${l.slice(60)}` : l))).toEqual(plain);
  });

  it('names four at most, and only on a correction', () => {
    expect(() => buildEntrySummary(correction(['1', '2', '3', '4', '5']))).toThrow(/at most 4/);
    expect(() => buildEntrySummary(correction(['1'], { action: 'A' }))).toThrow(/correction/);
  });
});
