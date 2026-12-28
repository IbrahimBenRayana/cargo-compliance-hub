/**
 * The entry's own estimate against figures worked out by hand, once the
 * chapter 99 numbers are on the line.
 *
 * Rate texts are the USITC General column, 2026 HTS Revision 24, word for
 * word. Values and numbers are the cases of the Dec 24 2026 rate check;
 * the ones marked INVENTED are made up to cover a rate form.
 */
import { describe, it, expect } from 'vitest';
import { estimateDutyForBody } from '../dutyEstimate.js';
import { StaticRateSource } from '../../abi-engine/duty/engine.js';
import { entryBody, type EntryBodyOptions } from './fixtures/entryBody.js';

const PLUS = 'The duty provided in the applicable subheading + ';
const RATES = new StaticRateSource({
  '6110202079': '16.5%', '8507600090': '3.4%', '9617001000': '7.2%', '7610100010': '5.7%', '9403509080': 'Free',
  '3920200000': '3%', '8708295060': '2.5%',
  '99038815': `${PLUS}7.5%`,
  '99039106': `${PLUS}25%`,
  '99030531': `${PLUS}12.5%`,
  '99030584': `${PLUS}12.5%`,
  '99038202': `${PLUS}50%`,
  '99039405': `${PLUS}25%`,
  '99030590': 'The duty provided in the applicable subheading',
  '99030538': 'The duty provided in the applicable subheading',
  '99030539': '10%',
  '99039443': '15%',
});

async function estimate(opts: EntryBodyOptions) {
  const body = entryBody(opts);
  body.dates.entryDate = '20261229';
  const result = await estimateDutyForBody(body, RATES);
  if (!result.estimable) throw new Error(JSON.stringify(result.issues));
  return result;
}

describe('the entry estimate with its chapter 99 numbers', () => {
  it('leaves out every added tariff until its number is on the line', async () => {
    expect((await estimate({ hts: '8507600090' })).totals.dutyCents).toBe(34_000);
  });

  it.each<[string, EntryBodyOptions, number]>([
    ['CN sweater: 16.5 + 7.5 + 12.5', { hts: '6110202079', ch99: ['99038815', '99030531'] }, 365_000],
    ['CN power bank, not an auto part: 3.4 + 25 + 12.5', { hts: '8507600090', ch99: ['99039106', '99030531'] }, 409_000],
    ['CN battery that is an auto part: 3.4 + 25 + 25, 9903.05.90 at 0%', { hts: '8507600090', ch99: ['99039106', '99030590', '99039405'] }, 534_000],
    ['CN vacuum bottle: 7.2 + 12.5', { hts: '9617001000', ch99: ['99030531'] }, 197_000],
    ['CN aluminum window frame: 5.7 + 7.5 + 50, 9903.05.90 at 0%', { hts: '7610100010', ch99: ['99038815', '99030590', '99038202'] }, 632_000],
    ['VN dresser: free + 12.5', { hts: '9403509080', origin: 'VN', ch99: ['99030584'] }, 125_000],
    ['EU sweater, column 1 over the 10% floor: 16.5 only', { hts: '6110202079', origin: 'IT', value: 600_000, ch99: ['99030538'] }, 9_900_000],
    ['INVENTED: EU film, column 1 under the 10% floor: 10 in all, not 3 + 10', { hts: '3920200000', origin: 'IT', ch99: ['99030539'] }, 100_000],
    ['INVENTED: JP auto part under the 15% floor: 15 in all, 9903.05.90 at 0%', { hts: '8708295060', origin: 'JP', ch99: ['99030590', '99039443'] }, 150_000],
  ])('%s', async (_name, opts, dutyCents) => {
    expect((await estimate(opts)).totals.dutyCents).toBe(dutyCents);
  });

  it('gives the same duty whatever order the numbers were added in', async () => {
    const added = ['99038202', '99030590', '99038815'];
    const result = await estimate({ hts: '7610100010', ch99: added });
    expect(result.totals.dutyCents).toBe(632_000);
    expect(result.lines[0].htsNumbers).toEqual(['99038815', '99030590', '99038202', '7610100010']);
  });

  it('charges the processing and harbor fees on the goods only: $34.64 and $12.50, and the FY2027 cap', async () => {
    expect((await estimate({ hts: '8507600090', ch99: ['99039106', '99030531'] })).totals)
      .toMatchObject({ mpfCents: 3_464, hmfCents: 1_250, totalCents: 413_714 });
    expect((await estimate({ hts: '6110202079', origin: 'IT', value: 600_000, ch99: ['99030538'] })).totals)
      .toMatchObject({ mpfCents: 67_086, hmfCents: 75_000 });
  });

  // Not a wish: 7 CFR 1205.510 sets the fee and the engine does not work it
  // out. The review step warns about it; remove this test with the gap.
  it('does not work out the cotton fee (class 056)', async () => {
    const result = await estimate({ hts: '6110202079', ch99: ['99038815', '99030531'] });
    expect(result.totals.fees.map((f) => f.classCode).sort()).toEqual(['499', '501']);
  });
});
