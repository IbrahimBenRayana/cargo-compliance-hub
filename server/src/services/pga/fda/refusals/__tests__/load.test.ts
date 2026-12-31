/** Reading FDA's import refusals (docs/specs/fda-pga.md, "Past refusals of a firm"): all of them, or none. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askFda, entryOf, nameKey, readRefusals, type Ask } from '../read.js';

const row = (over: object = {}) => ({
  FEINumber: '3004314312', FirmName: 'Pt. Sekar Bumi, Tbk.', City: 'Kabupaten Sidoarjo', CountryCode: 'ID',
  ProductCodeDescription: 'SHRIMP AND PRAWNS', RefusalDate: '2026-12-23', ShipmentID: 'N35-0336384-7/20002/1', ...over,
});
const answer = (rows: object[], total = rows.length) => ({ statuscode: 400, message: 'Success.', totalrecordcount: total, resultcount: rows.length, result: rows });
const NONE = { statuscode: 412, message: 'No results found.', resultcount: 0 };
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const read = (ask: Ask, from: string, to: string) => readRefusals(ask, day(from), day(to), { pause: 0, gaps: true }).then((r) => r.rows);

describe('a firm name', () => {
  it.each([
    ['Pt. Sekar Bumi, Tbk.', 'SEKAR BUMI'],
    ["Dr. Reddy's Laboratories Ltd", 'DR REDDYS LABORATORIES'],
    ['DR REDDYS LABORATORIES LIMITED', 'DR REDDYS LABORATORIES'],
    ['Zhuhai Qisitech Co., Ltd.', 'ZHUHAI QISITECH'],
    ['Müller GmbH & Co. KG', 'MULLER'],
    ['Conservas Ñandú S.A. de C.V.', 'CONSERVAS NANDU'],
    ['A & D CO., LTD.', 'AD'],
    ...['Gelpharma S.A. de C.V.', 'Gelpharma S.A de C.V', 'GELPHARMA S. A. DE C. V.', 'Gelpharma S A DE CV', 'Gelpharma S/A'].map((n) => [n, 'GELPHARMA']),
    ['J. C. Udeozor & Sons', 'JC UDEOZOR SONS'],
    ['E & Y Trading', 'EY TRADING'],
    ['BIO ZOO S.A. DE C.V.', 'BIO ZOO'],
    ['Top Glove Sdn. Bhd.', 'TOP GLOVE'],
    ['Minh Phu Joint Stock Company', 'MINH PHU'],
    ['Łódź Foods Sp. z o.o.', 'LODZ FOODS'],
    ['Søren Ærø A/S', 'SOREN AERO'],
    // Nothing but legal forms: kept, so that it is never empty.
    ['Pvt', 'PVT'],
    ['  ', ''],
    ['上海食品有限公司', '上海食品有限公司'],
  ])('%s is compared as %s', (name, key) => expect(nameKey(name)).toBe(key));
});

it('knows the entry a line was on', () => {
  expect(entryOf('N35-0336384-7/20002/1')).toBe('N35-0336384-7');
  expect(entryOf('GLD-2506005-8/10002/1')).toBe('GLD-2506005-8');
});

describe('reading', () => {
  it('asks two weeks at a time, without a gap or a day twice', async () => {
    const ask = vi.fn<Ask>(async () => NONE);
    expect(await read(ask, '2026-12-01', '2026-12-31')).toEqual([]);
    expect(ask.mock.calls).toEqual([['2026-12-01', '2026-12-14'], ['2026-12-15', '2026-12-28'], ['2026-12-29', '2026-12-31']]);
  });

  it('keeps what the warning needs', async () => {
    expect(await read(async () => answer([row({ FEINumber: '0003004312' })]), '2026-12-20', '2026-12-24')).toEqual([{
      fei: '3004312', firmName: 'Pt. Sekar Bumi, Tbk.', nameKey: 'SEKAR BUMI', city: 'Kabupaten Sidoarjo', country: 'ID',
      product: 'SHRIMP AND PRAWNS', refusedOn: day('2026-12-23'), entry: 'N35-0336384-7',
    }]);
  });

  it('halves the dates when FDA has more than it sends at once', async () => {
    const ask = vi.fn<Ask>(async (from, to) => (from === '2026-12-01' && to === '2026-12-04' ? answer([row()], 6000) : answer([row({ RefusalDate: from })])));
    expect(await read(ask, '2026-12-01', '2026-12-04')).toHaveLength(2);
    expect(ask.mock.calls.slice(1)).toEqual([['2026-12-01', '2026-12-02'], ['2026-12-03', '2026-12-04']]);
  });

  it.each([
    ['fewer rows than its own total on one day', answer([row()], 2)],
    ['no total', { ...answer([row()]), totalrecordcount: undefined }],
    ['an error', { statuscode: 401, message: 'Unauthorized' }],
    ['a page instead of data', '<html>'],
    ['a row of another day', answer([row({ RefusalDate: '2025-01-01' })])],
  ])('stops at %s', async (_what, body) => {
    await expect(read(async () => body, '2026-12-23', '2026-12-23')).rejects.toThrow();
  });

  it('asks again when an answer does not add up, and takes the one that does', async () => {
    const ask = vi.fn<Ask>().mockResolvedValueOnce({ statuscode: 500 }).mockResolvedValueOnce(answer([row()], 2)).mockResolvedValue(answer([row()]));
    expect(await read(ask, '2026-12-23', '2026-12-23')).toHaveLength(1);
  });

  it('does not believe two weeks of the past without a refusal; the last few may still come', async () => {
    const but = (empty: string): Ask => async (from) => (from === empty ? NONE : answer([row({ RefusalDate: from })]));
    const whole = (ask: Ask) => readRefusals(ask, day('2026-10-01'), day('2026-12-31'), { pause: 0 });
    await expect(whole(but('2026-10-15'))).rejects.toThrow('2026-10-15 to 2026-10-28');
    expect((await whole(but('2026-12-24'))).rows).toHaveLength(6);
  });

  it('leaves out and counts a row it cannot use, and stops when there are many', async () => {
    const good = Array.from({ length: 1000 }, () => row());
    const bad = [row({ FEINumber: null }), row({ RefusalDate: 'soon' }), row({ CountryCode: '' })];
    const one = (rows: object[]) => readRefusals(async () => answer(rows), day('2026-12-23'), day('2026-12-23'), { pause: 0, gaps: true });
    const r = await one([...good, ...bad]);
    expect([r.rows.length, r.unusable]).toEqual([1000, 3]);
    await expect(one([...good, ...bad, ...bad])).rejects.toThrow('6 of 1006');
  });

  it('tries again after a lost answer, and gives up after the third', async () => {
    const lost = vi.fn<Ask>().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(answer([row()]));
    expect(await read(lost, '2026-12-23', '2026-12-23')).toHaveLength(1);
    const dead = vi.fn<Ask>().mockRejectedValue(new Error('timeout'));
    await expect(read(dead, '2026-12-23', '2026-12-23')).rejects.toThrow('timeout');
    expect(dead).toHaveBeenCalledTimes(3);
  });
});

describe('the key', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('is never in an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('should not be asked'); }));
    for (const key of ['secret\nvalue', 'secret value ']) {
      const err = await askFda('user', key)('2026-12-01', '2026-12-02').catch((e: Error) => e);
      expect((err as Error).message).toMatch(/FDA_DASHBOARD_KEY/);
      expect((err as Error).message).not.toContain('secret');
    }
  });
});
