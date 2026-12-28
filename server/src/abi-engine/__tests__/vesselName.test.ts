/**
 * Conveyance name (20-record columns 21-40). The vessel table marks it M,
 * mandatory: "Report the identity of the conveyance, supplied by the
 * Carrier" (Entry Summary Create/Update, ESF-148). Every other mode of
 * transport marks it A, allowed.
 */
import { describe, it, expect } from 'vitest';
import { migrateV1ToV2 } from '../payload/migrateV1.js';
import { enrichWithDuty, StaticRateSource } from '../duty/engine.js';
import { toAeEntrySummaryInput } from '../payload/toAeInput.js';
import { buildEntrySummary } from '../ae/builder.js';
import type { RecordCodecError } from '../records/codec.js';
import { entryBody } from '../../services/__tests__/fixtures/entryBody.js';

const SEND = { strict: true, units: new Map([['8507600030', [{ code: 'NO', name: 'number' }]]]) };
function entry(vesselName: string | undefined, mode = '11') {
  const b = entryBody();
  b.modeOfTransport = mode;
  b.manifest[0].carrier.vesselName = vesselName;
  return b;
}
async function record20(...args: Parameters<typeof entry>) {
  const priced = await enrichWithDuty(migrateV1ToV2(entry(...args), SEND), new StaticRateSource({ '8507600030': '3.4%' }), { applicabilityDate: '20260820' });
  return buildEntrySummary(toAeEntrySummaryInput(priced, 'A')).find((l) => l.startsWith('20'))!;
}
function problems(...args: Parameters<typeof entry>): string[] {
  try { migrateV1ToV2(entry(...args), SEND); return []; } catch (err) { return (err as RecordCodecError).issues.map((i) => i.message); }
}

describe('vessel name', () => {
  it('goes out in columns 21-40', async () => {
    expect((await record20(' Example Star ')).slice(20, 40)).toBe('EXAMPLE STAR        ');
  });
  it.each(['10', '11'])('is required for mode %s', (mode) => {
    for (const blank of [undefined, ' ']) expect(problems(blank, mode)).toEqual(['CBP needs the vessel name for a vessel entry. Fill it in on the Manifest step.']);
  });
  it('sends freight and insurance charges in whole dollars, columns 27-36 of the line record', async () => {
    const line40 = async (chargesUsd?: number) => {
      const b = entry('EXAMPLE STAR');
      b.manifest[0].invoices[0].items[0].chargesUsd = chargesUsd;
      const priced = await enrichWithDuty(migrateV1ToV2(b, SEND), new StaticRateSource({ '8507600030': '3.4%' }), { applicabilityDate: '20260820' });
      return buildEntrySummary(toAeEntrySummaryInput(priced, 'A')).find((l) => l.startsWith('40'))!.slice(26, 36);
    };
    expect(await line40(400)).toBe('0000000400');
    expect(await line40()).toBe('0000000000');
  });
  it.each(['CTN', 'PLT', 'DRM', 'SET'])('stops a draft saved with the old packaging unit %s', (unit) => {
    const b = entry('EXAMPLE STAR');
    b.manifest[0].quantityUOM = unit;
    expect(() => migrateV1ToV2(b, SEND)).toThrow(/packaging codes/);
  });
  it('is neither asked for nor sent for another mode', async () => {
    expect(problems(undefined, '30')).toEqual([]);
    expect((await record20('EXAMPLE STAR', '30')).slice(20, 40).trim()).toBe('');
  });
});
