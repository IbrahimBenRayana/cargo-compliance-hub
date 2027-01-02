import { describe, expect, it } from 'vitest';
import { statementRefusals, type StatementPayer } from '../statementRules.js';

const client = (over: Partial<StatementPayer> = {}): StatementPayer => ({ kept: 'client', name: 'Acme Imports', achMethod: 'DEBIT', pmsEnrolled: true, hasPun: true, ...over });
const check = (typeCode: number | undefined, payer: StatementPayer | null, over: { filerCode?: string; environment?: 'NONE' | 'CERT' | 'PROD'; dueCents?: number } = {}) =>
  statementRefusals({ typeCode, payer, filerCode: over.filerCode ?? 'AB1', environment: over.environment ?? 'PROD', dueCents: over.dueCents ?? 12_500 }).map((i) => i.message);

describe('statement payment on an entry', () => {
  it('type 1 is never refused, whatever the payer says', () => {
    expect(check(1, client({ achMethod: 'DEBIT', hasPun: false, pmsEnrolled: false }))).toEqual([]);
    expect(check(undefined, null, { filerCode: 'S7P' })).toEqual([]);
  });

  it('under our own filer code only type 1 in production; CBP\'s test system may use statements', () => {
    expect(check(2, null, { filerCode: 'S7P' })).toEqual([expect.stringContaining('Statements need your own filer code')]);
    expect(check(7, client(), { filerCode: 'S7P' })).toHaveLength(1);
    expect(check(2, null, { filerCode: 'S7P', environment: 'CERT' })).toEqual([]);
  });

  it('ACH Debit without a payer unit number, saying where to add it', () => {
    expect(check(3, client({ hasPun: false }))).toEqual(["Acme Imports pays by ACH Debit and has no payer unit number on file. Add it in the client's file, or pay this entry on its own (type 1)."]);
    expect(check(2, { ...client({ hasPun: false }), kept: 'org', name: 'Your company' })[0]).toContain('Add it in Settings, CBP identity');
  });

  it('types 6 to 8 need periodic monthly set up; not yet marked counts as not', () => {
    for (const pms of [false, null]) expect(check(7, client({ pmsEnrolled: pms }))[0]).toContain('not marked as set up for periodic monthly statements');
    expect(check(5, client({ pmsEnrolled: false }))).toEqual([]);
  });

  it('ACH Credit on a daily statement only when money is owed', () => {
    const credit = client({ achMethod: 'CREDIT', hasPun: false });
    for (const t of [2, 3, 5]) expect(check(t, credit)[0]).toContain('ACH Credit, which cannot pay a daily statement');
    expect(check(3, credit, { dueCents: 0 })).toEqual([]);
    expect(check(7, credit)).toEqual([]);
  });

  it('a payer nobody knows, or one with nothing on file, is not refused', () => {
    expect(check(3, null)).toEqual([]);
    expect(check(3, client({ achMethod: null, pmsEnrolled: null, hasPun: false }))).toEqual([]);
  });

  it('every reason, at once', () => {
    expect(check(7, client({ hasPun: false, pmsEnrolled: false }))).toHaveLength(2);
  });
});
