import { describe, expect, it, vi } from 'vitest';
import type { ABIDocumentDraft, DutyCalcItemResult, DutyCalcRequest } from '@/api/client';
import {
  addNumber, agenciesFromCodes, compareLine, cottonFee, metalContentUnknown, metalNumbers, rateLines, runCheck, type Outcome,
} from '../tariffCheck';
import { CN_BATTERY, CN_BATTERY_NOT_AUTO, CN_BOTTLE, CN_SWEATER, CN_WINDOW, IT_SWEATER, VN_DRESSER } from './fixtures/rateAnswers';

type Item = Record<string, unknown>;
const item = (hts: string, more: Item = {}): Item => ({
  sku: 'SKU-1', htsNumber: hts, description: 'Example goods', origin: { country: 'CN' },
  values: { currency: 'USD', exchangeRate: 1, totalValueOfGoods: 10000 }, quantity1: '500 NO', quantity2: '1,000.5 KG',
  parties: [{ type: 'manufacturer', name: 'Example Works', taxId: '12-3456789' }], ...more,
});
const entry = (...invoices: Item[][]): ABIDocumentDraft => ({
  entryType: '01', modeOfTransport: '11', entryNumber: 'ZZZ-1234567-8', dates: { entryDate: '20261229' },
  ior: { name: 'Example Imports', number: '12-3456789' },
  manifest: [{ invoices: invoices.map((items) => ({ invoiceNumber: 'INV', items })) }],
} as unknown as ABIDocumentDraft);

const reply = (...items: DutyCalcItemResult[]) => ({ data: { items } }) as never;
const byHts = (all: DutyCalcItemResult[]) => async (body: DutyCalcRequest) =>
  reply(...body.items.map((i) => all.find((a) => a.classification.hts === i.hts)!));
const check = (draft: ABIDocumentDraft, calculate: Parameters<typeof runCheck>[2], exempt: number[] = []) =>
  runCheck(rateLines(draft), new Set(exempt), calculate);
const answer = (o: Outcome | undefined) => (o?.state === 'answered' ? o.answer : undefined);

describe('what is sent', () => {
  it('sends only what a rate needs: no names, tax IDs, entry number or description', async () => {
    const calculate = vi.fn(byHts([CN_BATTERY]));
    await check(entry([item('8507600090', { spiClaimCode: 'S', cottonFeeExemption: 'Y', aluminumPercentage: 0, steelPercentage: 85 })]), calculate);
    expect(calculate.mock.calls[0][0]).toEqual({
      entryType: 'formal', modeOfTransportation: 'ocean', estimatedEntryDate: '12/29/2026', countryOfOrigin: 'CN', currency: 'USD',
      items: [{ hts: '8507600090', description: 'Goods', totalValue: 10000, quantity1: 500, quantity2: 1000.5, spi: 'S', steelPercentage: 85, isCottonExempt: true }],
    });
  });

  it('asks once per country of origin and currency, and puts each answer back on its own line', async () => {
    const calculate = vi.fn(byHts([CN_BATTERY, CN_WINDOW, VN_DRESSER]));
    const out = await check(entry(
      [item('8507600090'), item('9403509080', { origin: { country: 'VN' } })],
      [item('7610100010')],
    ), calculate);
    expect(calculate.mock.calls.map(([b]) => [b.countryOfOrigin, b.items.length])).toEqual([['CN', 2], ['VN', 1]]);
    expect([0, 1, 2].map((i) => answer(out.get(i))?.classification.hts)).toEqual(['8507600090', '9403509080', '7610100010']);
  });

  it('sends at most 50 lines at a time', async () => {
    const calculate = vi.fn(byHts([CN_BATTERY]));
    const out = await check(entry(Array.from({ length: 51 }, () => item('8507600090'))), calculate);
    expect(calculate.mock.calls.map(([b]) => b.items.length)).toEqual([50, 1]);
    expect(out.size).toBe(51);
  });

  it('says a line is not an auto part when the filer said so, here or on the entry', async () => {
    const calculate = vi.fn(byHts([CN_BATTERY]));
    await check(entry([item('8507600090'), item('8507600090'), item('8507600090', { autoPartsExemption: 'Y' })]), calculate, [1]);
    expect(calculate.mock.calls[0][0].items.map((i) => i.isAutoPartExempt)).toEqual([undefined, true, true]);
  });
});

describe('lines that cannot be checked', () => {
  it.each<[string, ABIDocumentDraft, string[]]>([
    ['HTS number', entry([item('850760')]), ['a 10-digit HTS number']],
    ['value', entry([item('8507600090', { values: { currency: 'USD', totalValueOfGoods: 0 } })]), ['a value']],
    ['origin', entry([item('8507600090', { origin: { country: '' } })]), ['a country of origin']],
    ['date', { ...entry([item('8507600090')]), dates: {} }, ['an entry date']],
    ['mode', { ...entry([item('8507600090')]), modeOfTransport: '50' }, ['transport by vessel, rail, truck or air']],
    ['entry type', { ...entry([item('8507600090')]), entryType: '86' }, ['entry type 01, 03 or 11']],
  ])('names a missing %s and sends nothing', async (_n, draft, needs) => {
    const calculate = vi.fn();
    expect(rateLines(draft)[0].needs).toEqual(needs);
    expect((await check(draft, calculate)).size).toBe(0);
    expect(calculate).not.toHaveBeenCalled();
  });

  it('keeps the other lines when the lookup refuses one', async () => {
    const calculate = vi.fn(async (body: DutyCalcRequest) => {
      if (body.items.length === 2) throw Object.assign(new Error('x'), { status: 400, body: { issues: [{ path: ['items', 0, 'hts'], message: "HTS code '1234567890' is not found in the system" }] } });
      return reply(CN_BATTERY);
    });
    const out = await check(entry([item('1234567890'), item('8507600090')]), calculate);
    expect(out.get(0)).toEqual({ state: 'failed', reason: 'hts' });
    expect(out.get(1)?.state).toBe('answered');
  });

  // The server files this one under 'hts' because the message also names the HTS code.
  it('blames the trade program claim, not the HTS number, when the lookup does', async () => {
    const message = "The Special Program Indicator 'MX' does not exist for the HTS code '7320201000', or it does not match the Country Of Origin 'CN'.";
    const out = await check(entry([item('7320201000')]), async () => { throw Object.assign(new Error('x'), { status: 400, body: { issues: [{ path: ['items', 0, 'hts'], message }] } }); });
    expect(out.get(0)).toEqual({ state: 'failed', reason: 'spi' });
  });

  it.each<[string, number | undefined, string]>([
    ['no connection', undefined, 'unreachable'], ['a gateway error', 502, 'unreachable'], ['too many requests', 429, 'busy'],
    ['a plan without it', 403, 'plan'], ['an unexplained refusal', 400, 'refused'],
  ])('tells %s apart', async (_n, status, reason) => {
    const out = await check(entry([item('8507600090')]), async () => { throw Object.assign(new Error('x'), { status, body: {} }); });
    expect(out.get(0)).toEqual({ state: 'failed', reason });
  });

  it('keeps one country when the other fails', async () => {
    const out = await check(entry([item('8507600090'), item('9403509080', { origin: { country: 'VN' } })]),
      async (b) => { if (b.countryOfOrigin === 'CN') throw new Error('x'); return reply(VN_DRESSER); });
    expect([out.get(0)?.state, out.get(1)?.state]).toEqual(['failed', 'answered']);
  });

  it.each<[string, unknown]>([
    ['another HTS number', { data: { items: [CN_WINDOW] } }],
    ['too few lines', { data: { items: [] } }],
    ['no list of tariffs', { data: { items: [{ ...CN_BATTERY, subheadings: undefined }] } }],
    ['nothing', {}],
  ])('does not read an answer with %s as "nothing missing"', async (_n, res) => {
    const out = await check(entry([item('8507600090')]), async () => res as never);
    expect(out.get(0)).toEqual({ state: 'failed', reason: 'unreadable' });
  });
});

describe('comparing with the numbers on the line', () => {
  const missing = (a: DutyCalcItemResult, on: string[] = []) => compareLine(on, a).missing.map((m) => [m.number, m.rate, m.duty]);

  it.each<[string, DutyCalcItemResult, unknown]>([
    ['CN sweater', CN_SWEATER, [['99038815', 7.5, 750], ['99030531', 12.5, 1250]]],
    ['CN battery, auto part', CN_BATTERY, [['99039106', 25, 2500], ['99030590', 0, 0], ['99039405', 25, 2500]]],
    ['CN battery, not an auto part', CN_BATTERY_NOT_AUTO, [['99039106', 25, 2500], ['99030531', 12.5, 1250]]],
    ['CN vacuum bottle', CN_BOTTLE, [['99030531', 12.5, 1250]]],
    ['CN window frame', CN_WINDOW, [['99038815', 7.5, 750], ['99030590', 0, 0], ['99038202', 50, 5000]]],
    ['VN dresser', VN_DRESSER, [['99030584', 12.5, 1250]]],
    ['IT sweater over the EU floor', IT_SWEATER, [['99030538', 0, 0]]],
  ])('%s', (_n, a, expected) => { expect(missing(a)).toEqual(expected); });

  it('names the program, the CSMS message and an exemption', () => {
    const [first, second] = compareLine([], CN_BATTERY).missing;
    expect(first).toMatchObject({ name: 'Section 301 - China (Four-Year Review)', csms: '63577329', exemption: false });
    expect(second).toMatchObject({ number: '99030590', exemption: true });
  });

  it('separates what is missing from what the check did not return', () => {
    const c = compareLine(['99039106', '99038803'], CN_BATTERY_NOT_AUTO);
    expect(c.missing.map((m) => m.number)).toEqual(['99030531']);
    expect(c.notReturned).toEqual(['99038803']);
  });

  it('reads dotted and padded numbers, once each, and ignores numbers outside chapter 99', () => {
    const s = CN_BOTTLE.subheadings[0];
    const a = { ...CN_BOTTLE, subheadings: [{ ...s, hts: '9903.05.31' }, { ...s, hts: '9903053100' }, { ...s, hts: '98020080' }] };
    expect(compareLine([], a).missing.map((m) => m.number)).toEqual(['99030531']);
  });
});

describe('what the answer says besides', () => {
  it('finds the cotton fee', () => {
    expect(cottonFee(CN_SWEATER)).toBe(5.81);
    expect(cottonFee(CN_BATTERY)).toBe(0);
    expect(cottonFee({ ...CN_BATTERY, userFee: 47.14 })).toBe(0);
  });

  it('knows when a metal article was priced without its metal content', () => {
    const [bare, stated] = rateLines(entry([item('7610100010'), item('7610100010', { aluminumPercentage: 100 })]));
    expect(metalContentUnknown(bare, CN_WINDOW)).toBe(true);
    expect(metalContentUnknown(stated, CN_WINDOW)).toBe(false);
    expect(metalContentUnknown(bare, CN_BATTERY)).toBe(false);
  });

  it('names the agency of each flag, and says "required" only where the CBP list we hold does', () => {
    expect(agenciesFromCodes(['EP7', 'AL1', 'CP1'])).toEqual([
      { agency: 'EPA', code: 'EP7', required: false },
      { agency: 'USDA-APHIS', code: 'AL1', required: false },
      { agency: 'CPSC', code: 'CP1', required: false },
    ]);
    expect(agenciesFromCodes(['FD2', 'FD4'])).toEqual([{ agency: 'FDA', code: 'FD2', required: true }, { agency: 'FDA', code: 'FD4', required: true }]);
    expect(agenciesFromCodes(['ZZ9', null, { x: 1 }, ''])).toEqual([{ agency: 'Another agency', code: 'ZZ9', required: false }]);
    expect(agenciesFromCodes(undefined)).toEqual([]);
  });
});

describe('Section 232 metals numbers', () => {
  const [line] = rateLines(entry([item('7610100010', { additionalHtsNumbers: ['99038815', '99038203'] })]));
  it('finds them on the line, and in the answer, including the ones at no added duty', () => {
    expect(metalNumbers(line)).toEqual(['99038203']);
    expect(metalNumbers(line, CN_WINDOW)).toEqual(['99038203', '99038202']);
  });
  it('finds none in autos, auto parts or Section 301', () => {
    expect(metalNumbers(rateLines(entry([item('8507600090', { additionalHtsNumbers: ['99039405', '99039106', '99030590'] })]))[0], CN_BATTERY)).toEqual([]);
  });
  it('asks for nothing on US goods, where CBP does not accept the declaration', () => {
    const [us] = rateLines(entry([item('7610100010', { origin: { country: 'US' }, additionalHtsNumbers: ['99038203'] })]));
    expect(metalNumbers(us)).toEqual([]);
  });
});

describe('adding a number', () => {
  const draft = entry([item('8507600090', { additionalHtsNumbers: ['99039106'] })], [item('7610100010')]);
  const numbers = (d: ABIDocumentDraft) => d.manifest!.flatMap((m) => m.invoices!.flatMap((i) => i.items!.map((it) => it.additionalHtsNumbers)));

  it('puts it after the ones already there, on that line only, and leaves the draft alone', () => {
    const before = JSON.stringify(draft);
    expect(numbers(addNumber(draft, 0, '99030531'))).toEqual([['99039106', '99030531'], undefined]);
    expect(numbers(addNumber(draft, 1, '99038202'))).toEqual([['99039106'], ['99038202']]);
    expect(JSON.stringify(draft)).toBe(before);
  });

  it('never adds one twice', () => {
    expect(numbers(addNumber(draft, 0, '99039106'))).toEqual([['99039106'], undefined]);
  });
});
