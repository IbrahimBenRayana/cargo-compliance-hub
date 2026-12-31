/**
 * PF (daily and periodic daily statement) and MS (periodic monthly
 * statement) parsing, docs/specs/cbp-ach.md task 1.
 *
 * Every record here is built by hand from the positions printed in CBP's
 * chapters (Daily Statement, Apr 23 2025; Periodic Monthly Statement, rev 7),
 * not from the parser's own record definitions. All values are synthetic.
 */
import { describe, expect, it } from 'vitest';
import { assertRecordDef, type RecordDef } from '../records/codec.js';
import { parseStatementBatch, statementAmountCents } from '../statements/parser.js';
import * as defs from '../statements/recordDefs.js';

/** An 80-character record with each [start, text] placed at its 1-based position. */
function rec(parts: [number, string][]): string {
  const chars = Array(80).fill(' ');
  for (const [start, text] of parts) {
    for (let i = 0; i < text.length; i++) chars[start - 1 + i] = text[i];
  }
  return chars.join('');
}

/** 11N money with 2 implied decimals: 125040 -> '00000125040'. */
const n11 = (cents: number) => String(cents).padStart(11, '0');

const envelope = (app: string, body: string[]) => [
  rec([[1, 'A'], [2, '1303S7P'], [14, '011427']]),
  rec([[1, 'B'], [4, '1303S7P'], [11, app]]),
  ...body,
  rec([[1, 'Y'], [4, '1303S7P']]),
  rec([[1, 'Z'], [2, '1303S7P']]),
];

// Daily statement 3327014A01: two entries of filer XYZ, printed Jan 14 2027.
const q1 = (entry: string, dutyCents: number, taxCents: number, extra: [number, string][] = []) =>
  rec([[1, 'Q1'], [3, '1303'], [7, 'XYZ'], [12, entry], [22, '12-3456789AB'], [34, '011427'], [40, n11(dutyCents)], [51, n11(taxCents)], [62, 'N'], [63, 'REF000001'], [78, '01'], ...extra]);
const q2 = (entry: string, paymentType: string, pay: string, extra: [number, string][] = []) =>
  rec([[1, 'Q2'], [3, '1303'], [7, 'XYZ'], [12, entry], [21, n11(0)], [32, n11(0)], [54, paymentType], [55, pay], [62, '1A2'], ...extra]);
const qa = (seq: string, fees: [string, number][]) =>
  rec([[1, 'QA'], [3, seq], ...fees.flatMap(([code, cents], i): [number, string][] => [[5 + i * 14, code], [8 + i * 14, n11(cents)]])]);
const q3 = (number: string) =>
  rec([[1, 'Q3'], [3, number], [15, '011427'], [21, 'XYZ'], [38, n11(150000)], [49, n11(0)], [60, n11(0)], [71, '1303']]);
const q4 = (dueCents: number | null, revenue = 2, nonRevenue = 0) =>
  rec([[1, 'Q4'], [3, n11(0)], [14, n11(0)], ...(dueCents === null ? [] : [[25, n11(dueCents)] as [number, string]]), [47, String(revenue).padStart(5, '0')], [52, String(nonRevenue).padStart(5, '0')]]);
const q5 = (number: string) =>
  rec([[1, 'Q5'], [3, number], [15, '011427'], [21, 'XYZ'], [38, n11(150000)], [49, n11(0)], [60, n11(0)], [71, '1303']]);
const q6 = (paidCents: number) =>
  rec([[1, 'Q6'], [3, n11(0)], [14, n11(0)], [25, n11(paidCents)], [47, '00002'], [52, '00000']]);

const preliminaryDaily = () => envelope('PF', [
  q1('00012345', 100000, 0), q2('00012345', '2', 'Y'), qa('01', [['499', 2500], ['501', 1250]]),
  q1('00012352', 50000, 0), q2('00012352', '2', 'Y'),
  q3('3327014A01'), q4(153750), rec([[1, 'QE'], [3, '01'], [5, '499'], [8, n11(2500)], [19, '501'], [22, n11(1250)]]),
]);

describe('statement record layouts', () => {
  const all = Object.entries(defs).filter((e): e is [string, RecordDef] => typeof e[1] === 'object' && 'fields' in e[1]);
  it.each(all)('%s covers positions 1-80 with no gap or overlap', (_name, def) => {
    expect(() => assertRecordDef(def)).not.toThrow();
  });
});

describe('statementAmountCents', () => {
  it('reads 11N with two implied decimals as integer cents', () => {
    expect(statementAmountCents('00000125040')).toBe(125040);
  });
  it('treats a blank amount as no amount, never zero', () => {
    expect(statementAmountCents('           ')).toBeUndefined();
    expect(statementAmountCents(undefined)).toBeUndefined();
  });
  it('refuses anything that is not all digits', () => {
    expect(statementAmountCents('0000012A040')).toBeUndefined();
  });
});

describe('parseStatementBatch: daily statement (PF)', () => {
  it('reads a preliminary daily statement: entries, fees and totals', () => {
    const r = parseStatementBatch(preliminaryDaily());
    expect(r.application).toBe('PF');
    expect(r.problems).toEqual([]);
    expect(r.statements).toHaveLength(1);
    const s = r.statements[0];
    expect(s).toMatchObject({
      statementNumber: '3327014A01',
      kind: 'DAILY',
      stage: 'PRELIMINARY',
      printDate: '011427',
      filerCode: 'XYZ',
      processingPort: '1303',
    });
    expect(s.preliminary).toMatchObject({ dutyCents: 150000, amountCents: 153750, revenueEntries: 2, nonRevenueEntries: 0 });
    expect(s.preliminary?.fees).toEqual([{ classCode: '499', cents: 2500 }, { classCode: '501', cents: 1250 }]);
    expect(s.final).toBeUndefined();
    expect(s.entries.map((e) => [e.entryFilerCode, e.entryNumber, e.dutyCents, e.payIndicator])).toEqual([
      ['XYZ', '00012345', 100000, 'Y'],
      ['XYZ', '00012352', 50000, 'Y'],
    ]);
    expect(s.entries[0]).toMatchObject({ port: '1303', importerNumber: '12-3456789AB', paymentTypeIndicator: '2', entryType: '01', deferredTax: false, brokerReference: 'REF000001', teamNumber: '1A2' });
    expect(s.entries[0].fees).toEqual([{ classCode: '499', cents: 2500 }, { classCode: '501', cents: 1250 }]);
    expect(s.entries[1].fees).toEqual([]);
  });

  it('tells a final statement by its Q5/Q6 paid totals', () => {
    const lines = preliminaryDaily();
    lines.splice(lines.length - 2, 0, q5('3327014A01'), q6(153750));
    const s = parseStatementBatch(lines).statements[0];
    expect(s.stage).toBe('FINAL');
    expect(s.final).toMatchObject({ amountCents: 153750, dutyCents: 150000 });
    expect(s.preliminary?.amountCents).toBe(153750);
  });

  it('marks a periodic daily statement from payment types 6, 7, 8', () => {
    const lines = envelope('PF', [q1('00012345', 100000, 0), q2('00012345', '7', 'Y'), q3('3327014B01'), q4(100000, 1)]);
    expect(parseStatementBatch(lines).statements[0].kind).toBe('PERIODIC_DAILY');
  });

  it('keeps pay, deferred tax and AD/CVD bond indicators per entry', () => {
    const lines = envelope('PF', [
      q1('00012345', 100000, 5000, [[62, 'Y']]), q2('00012345', '2', 'N', [[56, 'N'], [57, 'Y']]),
      q3('3327014A01'), q4(0, 0, 1),
    ]);
    const e = parseStatementBatch(lines).statements[0].entries[0];
    expect(e).toMatchObject({ payIndicator: 'N', cvdIndicator: 'N', addIndicator: 'Y', deferredTax: true, taxCents: 5000 });
  });

  it('leaves a blank total due undefined, so it can never be paid as $0', () => {
    const lines = envelope('PF', [q1('00012345', 0, 0), q2('00012345', '2', 'Y'), q3('3327014A01'), q4(null, 0, 1)]);
    expect(parseStatementBatch(lines).statements[0].preliminary?.amountCents).toBeUndefined();
  });

  it('reads entries deleted from a statement (Q7), up to four per record', () => {
    const lines = preliminaryDaily();
    lines.splice(lines.length - 2, 0, rec([[1, 'Q7'], [3, '3327014A01'], [13, 'XYZ'], [18, '00012352'], [26, 'ABI'], [29, 'XYZ'], [34, '00012360'], [42, 'CBP']]));
    const s = parseStatementBatch(lines).statements[0];
    expect(s.deleted).toEqual([
      { statementNumber: '3327014A01', entryFilerCode: 'XYZ', entryNumber: '00012352', source: 'ABI' },
      { statementNumber: '3327014A01', entryFilerCode: 'XYZ', entryNumber: '00012360', source: 'CBP' },
    ]);
  });

  it('splits two statements in one block', () => {
    const lines = envelope('PF', [
      q1('00012345', 100000, 0), q2('00012345', '2', 'Y'), q3('3327014A01'), q4(100000, 1),
      q1('00012352', 50000, 0), q2('00012352', '2', 'Y'), q3('3327014A02'), q4(50000, 1),
    ]);
    const r = parseStatementBatch(lines);
    expect(r.statements.map((s) => [s.statementNumber, s.entries.length, s.preliminary?.amountCents])).toEqual([
      ['3327014A01', 1, 100000],
      ['3327014A02', 1, 50000],
    ]);
  });

  it('never throws: a statement without totals is reported, not guessed', () => {
    const r = parseStatementBatch(envelope('PF', [q1('00012345', 100000, 0), q2('00012345', '2', 'Y')]));
    expect(r.statements).toEqual([]);
    expect(r.problems).toEqual(['entries with no statement totals (Q3) were left out']);
  });

  it('reports a record it does not know without failing the rest', () => {
    const lines = preliminaryDaily();
    lines.splice(2, 0, rec([[1, 'QZ']]));
    const r = parseStatementBatch(lines);
    expect(r.statements).toHaveLength(1);
    expect(r.problems).toEqual(["record 'QZ' is not in the statement chapters"]);
  });

  it('survives garbage', () => {
    expect(() => parseStatementBatch(['', 'nonsense', '\u0000'])).not.toThrow();
  });
});

describe('parseStatementBatch: periodic monthly statement (MS)', () => {
  // MS Q1/Q2/QA describe each periodic daily statement on the monthly one, not entries.
  const msQ1 = (pds: string, dutyCents: number) =>
    rec([[1, 'Q1'], [3, pds], [13, '1303'], [17, 'XYZ'], [20, '12-3456789AB'], [32, '011427'], [38, '011427'], [44, n11(dutyCents)], [55, n11(0)]]);
  const msQ2 = (dueCents: number) => rec([[1, 'Q2'], [3, n11(0)], [14, n11(0)], [25, n11(dueCents)]]);
  const msQ3 = rec([[1, 'Q3'], [3, '3327P02A01'], [13, '021727'], [19, '022227'], [25, 'XYZ'], [28, '12-3456789AB'], [40, n11(150000)], [51, n11(0)]]);
  const msQ4 = (dueCents: number) => rec([[1, 'Q4'], [3, n11(0)], [14, n11(0)], [25, n11(dueCents)]]);

  it('reads the monthly statement and the periodic daily statements on it', () => {
    const r = parseStatementBatch(envelope('MS', [
      msQ1('3327014B01', 100000), msQ2(100000),
      msQ1('3327021B01', 50000), msQ2(50000), rec([[1, 'QA'], [3, '01'], [5, '499'], [8, n11(2500)]]),
      msQ3, msQ4(152500),
    ]));
    expect(r.application).toBe('MS');
    expect(r.problems).toEqual([]);
    const s = r.statements[0];
    expect(s).toMatchObject({ statementNumber: '3327P02A01', kind: 'PERIODIC_MONTHLY', stage: 'PRELIMINARY', printDate: '021727', dueDate: '022227', filerCode: 'XYZ', entries: [] });
    expect(s.preliminary).toMatchObject({ dutyCents: 150000, amountCents: 152500, importerNumber: '12-3456789AB' });
    expect(s.periodicDaily.map((d) => [d.statementNumber, d.port, d.presentationDate, d.dutyCents, d.amountCents, d.fees])).toEqual([
      ['3327014B01', '1303', '011427', 100000, 100000, []],
      ['3327021B01', '1303', '011427', 50000, 50000, [{ classCode: '499', cents: 2500 }]],
    ]);
  });

  it('reads the final monthly statement and its deletions', () => {
    const r = parseStatementBatch(envelope('MS', [
      msQ1('3327014B01', 100000), msQ2(100000), msQ3, msQ4(100000),
      rec([[1, 'Q5'], [3, '3327P02A01'], [13, '021727'], [19, '022227'], [25, 'XYZ'], [40, n11(100000)]]),
      rec([[1, 'Q6'], [25, n11(100000)]]),
      rec([[1, 'Q7'], [3, '3327021B01'], [13, 'XYZ'], [18, '00012352'], [26, 'ABI']]),
    ]));
    const s = r.statements[0];
    expect(s.stage).toBe('FINAL');
    expect(s.final?.amountCents).toBe(100000);
    expect(s.deleted).toEqual([{ statementNumber: '3327021B01', entryFilerCode: 'XYZ', entryNumber: '00012352', source: 'ABI' }]);
  });
});
