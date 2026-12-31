/**
 * RM (ACH Debit Authorization, input PT) and PZ (its answer, E0 + E1),
 * docs/specs/cbp-ach.md task 2. Layouts from CBP's "ACH Debit
 * Authorization/Entry Summary Presentation" chapter, v9, Apr 17 2025
 * (docs/abi-engine/specs/statements/ach-debit-authorization-v9-2025-04.pdf).
 *
 * Expected records are placed by hand at the chapter's printed positions.
 * Every payer unit number here is made up.
 */
import { describe, expect, it } from 'vitest';
import { assertRecordDef, RecordCodecError } from '../records/codec.js';
import { buildBatch } from '../envelope/batch.js';
import {
  buildPaymentAuthorization,
  compareAnswerToAuthorization,
  parsePaymentAnswer,
  PT_INPUT,
  PZ_E0,
  PZ_E1,
  type PaymentAuthorizationInput,
} from '../statements/payment.js';

function rec(parts: [number, string][]): string {
  const chars = Array(80).fill(' ');
  for (const [start, text] of parts) {
    for (let i = 0; i < text.length; i++) chars[start - 1 + i] = text[i];
  }
  return chars.join('');
}

const FAKE_PUN = '999912';

const daily: PaymentAuthorizationInput = {
  paymentType: '02',
  method: 'ACH_DEBIT',
  payerUnitNumber: FAKE_PUN,
  statementFilerCode: 'XYZ',
  statementNumber: '3327014A01',
  amountCents: 125040,
};

function issuesOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (err) {
    if (err instanceof RecordCodecError) return err.issues.map((i) => i.message);
    throw err;
  }
  return [];
}

describe('payment record layouts', () => {
  it.each([PT_INPUT, PZ_E0, PZ_E1])('$name covers positions 1-80', (def) => {
    expect(() => assertRecordDef(def)).not.toThrow();
  });
});

describe('buildPaymentAuthorization (PT)', () => {
  it('writes an ACH Debit authorization for a daily statement at the chapter positions', () => {
    expect(buildPaymentAuthorization(daily)).toBe(
      rec([[1, 'PT'], [3, FAKE_PUN], [9, '02'], [11, 'XYZ'], [15, '3327014A01'], [25, '0000125040']]),
    );
  });

  it('writes a negation with code Y and the date', () => {
    expect(buildPaymentAuthorization({ ...daily, negationDate: '011427' })).toBe(
      rec([[1, 'PT'], [3, FAKE_PUN], [9, '02'], [11, 'XYZ'], [15, '3327014A01'], [25, '0000125040'], [35, 'Y'], [36, '011427']]),
    );
  });

  it('sends a zero amount as zeros, never blank', () => {
    expect(buildPaymentAuthorization({ ...daily, amountCents: 0 }).slice(24, 34)).toBe('0000000000');
  });

  it('lets an ACH Credit payer authorize a periodic daily statement with no payer unit number', () => {
    const line = buildPaymentAuthorization({ ...daily, method: 'ACH_CREDIT', payerUnitNumber: undefined, paymentType: '01' });
    expect(line.slice(2, 8)).toBe('      ');
    expect(line.slice(8, 10)).toBe('01');
  });

  it('lets an ACH Credit payer authorize a $0 daily statement, and nothing else daily', () => {
    const credit = { ...daily, method: 'ACH_CREDIT' as const, payerUnitNumber: undefined };
    expect(() => buildPaymentAuthorization({ ...credit, amountCents: 0 })).not.toThrow();
    expect(issuesOf(() => buildPaymentAuthorization(credit))).toEqual([
      'an ACH Credit payer authorizes only periodic daily statements and $0 daily statements',
    ]);
  });

  it('refuses an ACH Credit authorization that carries a payer unit number', () => {
    expect(issuesOf(() => buildPaymentAuthorization({ ...daily, method: 'ACH_CREDIT', paymentType: '01' }))).toEqual([
      'an ACH Credit authorization carries no payer unit number',
    ]);
  });

  it('requires a 6-digit payer unit number for ACH Debit, without echoing it', () => {
    for (const bad of [undefined, '12345', '1234567', '12A456', ' 99991']) {
      const issues = issuesOf(() => buildPaymentAuthorization({ ...daily, payerUnitNumber: bad }));
      expect(issues).toEqual(['ACH Debit needs the 6-digit payer unit number CBP assigned']);
      if (bad) expect(issues.join(' ')).not.toContain(bad.trim());
    }
  });

  it('refuses payment types not built yet (03 deferred tax, 04 single pay, 05 PSC)', () => {
    for (const t of ['03', '04', '05', '00']) {
      expect(issuesOf(() => buildPaymentAuthorization({ ...daily, paymentType: t as '01' }))).toEqual([
        `payment type '${t}' is not supported; only 01 (periodic daily) and 02 (daily) statements`,
      ]);
    }
  });

  it('refuses an amount that is not whole cents or does not fit 10 digits', () => {
    for (const bad of [-1, 12.5, Number.NaN, 10_000_000_000]) {
      expect(issuesOf(() => buildPaymentAuthorization({ ...daily, amountCents: bad }))).toEqual([
        'amount must be whole cents from 0 to 9999999999',
      ]);
    }
    expect(() => buildPaymentAuthorization({ ...daily, amountCents: 9_999_999_999 })).not.toThrow();
  });

  it('refuses a malformed statement number, filer code or negation date', () => {
    expect(issuesOf(() => buildPaymentAuthorization({ ...daily, statementNumber: '3327014A0' }))).toEqual([
      'statement number must be 10 letters or digits',
    ]);
    expect(issuesOf(() => buildPaymentAuthorization({ ...daily, statementFilerCode: 'X-Z' }))).toEqual([
      'statement filer code must be 3 letters or digits',
    ]);
    expect(issuesOf(() => buildPaymentAuthorization({ ...daily, negationDate: '131427' }))).toEqual([
      'negation date must be MMDDYY',
    ]);
  });

  it('fits an RM batch', () => {
    const lines = buildBatch({
      sender: { siteCode: '1303', idCode: 'S7P', password: 'X' },
      appId: 'RM',
      blocks: [{ port: '1303', filerCode: 'XYZ', transactionLines: [buildPaymentAuthorization(daily)] }],
    });
    expect(lines.map((l) => l.slice(0, 2))).toEqual(['A1', 'B ', 'PT', 'Y ', 'Z1']);
  });
});

describe('parsePaymentAnswer (PZ)', () => {
  const envelope = (body: string[]) => [
    rec([[1, 'A'], [2, '1303S7P'], [14, '011427']]),
    rec([[1, 'B'], [4, '1303XYZ'], [11, 'PZ']]),
    ...body,
    rec([[1, 'Y'], [4, '1303XYZ']]),
    rec([[1, 'Z'], [2, '1303S7P']]),
  ];
  const e0 = (occurrence: string, statement: string, pun: string, type: string, amount: string) =>
    rec([[1, 'E0'], [4, 'STMTNO'], [11, occurrence], [18, 'REF ID:'], [26, statement], [38, pun], [45, type], [48, amount]]);
  const e1 = (disposition: string, severity: string, code: string, narrative: string, extra: [number, string][] = []) =>
    rec([[1, 'E1'], [3, disposition], [4, severity], [5, code], [11, narrative], [51, 'XYZ'], [56, '3327014A01'], ...extra]);

  it('reads an accepted authorization', () => {
    const r = parsePaymentAnswer(envelope([
      e0('000001', '3327014A01', FAKE_PUN, '02', '0000125040'),
      e1('A', ' ', '01A', 'ACH DEBIT AUTHORIZATION ACCEPTED', [[69, '011427']]),
    ]));
    expect(r.application).toBe('PZ');
    expect(r.problems).toEqual([]);
    expect(r.answers).toEqual([{
      occurrence: 1,
      referenceType: 'STMTNO',
      statementNumber: '3327014A01',
      payerUnitNumber: FAKE_PUN,
      paymentType: '02',
      amountCents: 125040,
      outcome: 'ACCEPTED',
      dateAccepted: '011427',
      conditions: [{
        disposition: 'A',
        code: '01A',
        narrative: 'ACH DEBIT AUTHORIZATION ACCEPTED',
        filerCode: 'XYZ',
        statementNumber: '3327014A01',
        dateAccepted: '011427',
      }],
    }]);
  });

  it('reads a rejection with its fatal conditions', () => {
    const r = parsePaymentAnswer(envelope([
      e0('000001', '3327014A01', FAKE_PUN, '02', '0000125000'),
      e1(' ', 'F', '1A3', 'PAYMENT AMOUNT NOT EQUAL STATEMENT TOTAL', [[8, 'X01']]),
      e1('R', ' ', '01R', 'ACH DEBIT AUTHORIZATION REJECTED'),
    ]));
    const a = r.answers[0];
    expect(a.outcome).toBe('REJECTED');
    expect(a.dateAccepted).toBeUndefined();
    expect(a.conditions.map((c) => [c.disposition, c.severity, c.code, c.reason])).toEqual([
      [undefined, 'F', '1A3', 'X01'],
      ['R', undefined, '01R', undefined],
    ]);
  });

  it('keeps answers to several authorizations apart', () => {
    const r = parsePaymentAnswer(envelope([
      e0('000001', '3327014A01', FAKE_PUN, '02', '0000125040'), e1('A', ' ', '01A', 'ACCEPTED'),
      e0('000002', '3327014A02', FAKE_PUN, '02', '0000050000'), e1('R', ' ', '01R', 'REJECTED'),
    ]));
    expect(r.answers.map((a) => [a.occurrence, a.statementNumber, a.outcome])).toEqual([
      [1, '3327014A01', 'ACCEPTED'],
      [2, '3327014A02', 'REJECTED'],
    ]);
  });

  it('says so when an answer has no final disposition', () => {
    const r = parsePaymentAnswer(envelope([e0('000001', '3327014A01', FAKE_PUN, '02', '0000125040'), e1(' ', 'I', '999', 'NOTICE')]));
    expect(r.answers[0].outcome).toBe('NO_DISPOSITION');
  });

  it('treats an answer that says both accepted and rejected as rejected, and reports it', () => {
    const r = parsePaymentAnswer(envelope([e0('000001', '3327014A01', FAKE_PUN, '02', '0000125040'), e1('A', ' ', '01A', 'A'), e1('R', ' ', '01R', 'R')]));
    expect(r.answers[0].outcome).toBe('REJECTED');
    expect(r.problems).toEqual(["answer 1 for statement '3327014A01' is both accepted and rejected; read as rejected"]);
  });

  it('keeps an E1 that comes without its E0, keyed by the statement it names', () => {
    const r = parsePaymentAnswer(envelope([e1('A', ' ', '01A', 'ACCEPTED', [[69, '011427']])]));
    expect(r.answers).toHaveLength(1);
    expect(r.answers[0]).toMatchObject({ statementNumber: '3327014A01', outcome: 'ACCEPTED' });
    expect(r.answers[0].occurrence).toBeUndefined();
  });

  it('reports a record that is not E0 or E1, and survives garbage', () => {
    expect(parsePaymentAnswer(envelope([rec([[1, 'Q1']])])).problems).toEqual(["record 'Q1' is not in the PZ answer"]);
    expect(() => parsePaymentAnswer(['', '\u0000', 'E0'])).not.toThrow();
  });
});

describe('compareAnswerToAuthorization', () => {
  const answer = parsePaymentAnswer([
    rec([[1, 'B'], [4, '1303XYZ'], [11, 'PZ']]),
    rec([[1, 'E0'], [4, 'STMTNO'], [11, '000001'], [18, 'REF ID:'], [26, '3327014A01'], [38, FAKE_PUN], [45, '02'], [48, '0000125040']]),
    rec([[1, 'E1'], [3, 'A'], [5, '01A'], [11, 'ACCEPTED'], [56, '3327014A01']]),
    rec([[1, 'Y'], [4, '1303XYZ']]),
  ]).answers[0];

  it('finds nothing wrong when CBP echoes what we sent', () => {
    expect(compareAnswerToAuthorization(answer, daily)).toEqual([]);
  });

  it('names each field that differs, never its value', () => {
    const diffs = compareAnswerToAuthorization(answer, { ...daily, payerUnitNumber: '999913', amountCents: 125000, statementNumber: '3327014A02' });
    expect(diffs).toEqual(['statement number', 'payer unit number', 'amount']);
    expect(diffs.join(' ')).not.toContain('999913');
  });

  it('matches an ACH Credit authorization, which has no payer unit number', () => {
    const credit = { ...daily, method: 'ACH_CREDIT' as const, payerUnitNumber: undefined, paymentType: '01' as const };
    const echoed = { ...answer, payerUnitNumber: undefined, paymentType: '01' };
    expect(compareAnswerToAuthorization(echoed, credit)).toEqual([]);
  });
});
