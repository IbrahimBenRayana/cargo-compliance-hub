/**
 * Statement output records (docs/specs/cbp-ach.md).
 *
 * PF, the Daily and Periodic Daily Statement: ACE ABI CATAIR "Daily
 * Statement", rev 15, Apr 23 2025 (docs/abi-engine/specs/statements/
 * daily-statement.pdf), pp. 9-30.
 * MS, the Periodic Monthly Statement: CATAIR "Periodic Monthly Statement",
 * rev 7, Mar 6 2019 (periodic-monthly-statement.pdf), pp. 6-21.
 *
 * Both use the same record ids with different layouts: on MS, Q1/Q2/QA
 * describe each periodic daily statement, not entries. Amounts are 11N with
 * two implied decimals ("currently only supports 10 digit amounts", Note 1).
 */
import type { FieldDef, RecordDef } from '../records/codec.js';

/** Five fee class + amount pairs from position 5 (QA, QE, QJ; same on PF and MS). */
function feeFields(): FieldDef[] {
  const fields: FieldDef[] = [{ name: 'sequenceNumber', start: 3, end: 4, class: 'N', designation: 'M' }];
  for (let i = 0; i < 5; i++) {
    const at = 5 + i * 14;
    fields.push(
      { name: `feeClass${i + 1}`, start: at, end: at + 2, class: 'AN', designation: 'C' },
      { name: `feeAmount${i + 1}`, start: at + 3, end: at + 13, class: 'N', designation: 'C' },
    );
  }
  fields.push({ name: 'filler', start: 75, end: 80, class: 'S', designation: 'M' });
  return fields;
}

const fees = (id: 'QA' | 'QE' | 'QJ', name: string): RecordDef => ({
  id,
  name,
  fields: [{ name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: id }, ...feeFields()],
});

// ── PF: Daily and Periodic Daily Statement ─────────────────

/** Entry summary data, duty and tax (Q1, p. 10). */
export const PF_Q1: RecordDef = {
  id: 'Q1',
  name: 'DailyStatementEntry',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'Q1' },
    { name: 'port', start: 3, end: 6, class: 'N', designation: 'M' },
    { name: 'entryFilerCode', start: 7, end: 9, class: 'AN', designation: 'M' },
    { name: 'filler', start: 10, end: 11, class: 'S', designation: 'M' },
    { name: 'entryNumber', start: 12, end: 19, class: 'AN', designation: 'M' },
    { name: 'filler', start: 20, end: 21, class: 'S', designation: 'M' },
    { name: 'importerNumber', start: 22, end: 33, class: 'X', designation: 'C' },
    { name: 'printDate', start: 34, end: 39, class: 'D', designation: 'M' },
    { name: 'duty', start: 40, end: 50, class: 'N', designation: 'C' },
    { name: 'tax', start: 51, end: 61, class: 'N', designation: 'C' },
    { name: 'deferredTax', start: 62, end: 62, class: 'A', designation: 'C' },
    { name: 'brokerReference', start: 63, end: 71, class: 'X', designation: 'C' },
    { name: 'consolidated', start: 72, end: 72, class: 'A', designation: 'C' },
    { name: 'clientBranch', start: 73, end: 74, class: 'AN', designation: 'C' },
    { name: 'filler', start: 75, end: 77, class: 'S', designation: 'M' },
    { name: 'entryType', start: 78, end: 79, class: 'N', designation: 'M' },
    { name: 'filler', start: 80, end: 80, class: 'S', designation: 'M' },
  ],
};

/** Entry summary data continued (Q2, p. 13). */
export const PF_Q2: RecordDef = {
  id: 'Q2',
  name: 'DailyStatementEntryContinued',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'Q2' },
    { name: 'port', start: 3, end: 6, class: 'N', designation: 'M' },
    { name: 'entryFilerCode', start: 7, end: 9, class: 'AN', designation: 'M' },
    { name: 'filler', start: 10, end: 11, class: 'S', designation: 'M' },
    { name: 'entryNumber', start: 12, end: 19, class: 'AN', designation: 'M' },
    { name: 'filler', start: 20, end: 20, class: 'S', designation: 'M' },
    { name: 'antidumping', start: 21, end: 31, class: 'N', designation: 'C' },
    { name: 'countervailing', start: 32, end: 42, class: 'N', designation: 'C' },
    { name: 'filler', start: 43, end: 53, class: 'S', designation: 'M' },
    { name: 'paymentTypeIndicator', start: 54, end: 54, class: 'N', designation: 'M' },
    { name: 'payIndicator', start: 55, end: 55, class: 'A', designation: 'C' },
    { name: 'countervailingIndicator', start: 56, end: 56, class: 'A', designation: 'C' },
    { name: 'antidumpingIndicator', start: 57, end: 57, class: 'A', designation: 'C' },
    { name: 'filler', start: 58, end: 61, class: 'S', designation: 'M' },
    { name: 'teamNumber', start: 62, end: 64, class: 'AN', designation: 'C' },
    { name: 'reconInterest', start: 65, end: 72, class: 'N', designation: 'C' },
    { name: 'filler', start: 73, end: 80, class: 'S', designation: 'M' },
  ],
};

export const PF_QA = fees('QA', 'DailyStatementEntryFees');

/** Statement totals and duty/tax: Q3 preliminary (p. 17), Q5 final (p. 22); identical layouts. */
const pfTotals = (id: 'Q3' | 'Q5'): RecordDef => ({
  id,
  name: id === 'Q3' ? 'DailyStatementDueTotals' : 'DailyStatementPaidTotals',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: id },
    { name: 'statementNumber', start: 3, end: 12, class: 'AN', designation: 'M' },
    { name: 'filler', start: 13, end: 14, class: 'S', designation: 'M' },
    { name: 'printDate', start: 15, end: 20, class: 'D', designation: 'M' },
    { name: 'filerCode', start: 21, end: 23, class: 'AN', designation: 'M' },
    { name: 'filler', start: 24, end: 25, class: 'S', designation: 'M' },
    { name: 'importerNumber', start: 26, end: 37, class: 'X', designation: 'C' },
    { name: 'duty', start: 38, end: 48, class: 'N', designation: 'C' },
    { name: 'tax', start: 49, end: 59, class: 'N', designation: 'C' },
    { name: 'deferredTax', start: 60, end: 70, class: 'N', designation: 'C' },
    { name: 'processingPort', start: 71, end: 74, class: 'N', designation: 'M' },
    { name: 'filler', start: 75, end: 80, class: 'S', designation: 'M' },
  ],
});
export const PF_Q3 = pfTotals('Q3');
export const PF_Q5 = pfTotals('Q5');

/** Statement totals: Q4 amount due (p. 19), Q6 amount paid (p. 24); identical layouts. */
const pfAmounts = (id: 'Q4' | 'Q6'): RecordDef => ({
  id,
  name: id === 'Q4' ? 'DailyStatementAmountDue' : 'DailyStatementAmountPaid',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: id },
    { name: 'antidumping', start: 3, end: 13, class: 'N', designation: 'C' },
    { name: 'countervailing', start: 14, end: 24, class: 'N', designation: 'C' },
    { name: 'amount', start: 25, end: 35, class: 'N', designation: 'C' },
    { name: 'reconInterest', start: 36, end: 46, class: 'N', designation: 'C' },
    { name: 'revenueEntries', start: 47, end: 51, class: 'N', designation: 'M' },
    { name: 'nonRevenueEntries', start: 52, end: 56, class: 'N', designation: 'M' },
    { name: 'filler', start: 57, end: 80, class: 'S', designation: 'M' },
  ],
});
export const PF_Q4 = pfAmounts('Q4');
export const PF_Q6 = pfAmounts('Q6');

export const PF_QE = fees('QE', 'DailyStatementDueFees');
export const PF_QJ = fees('QJ', 'DailyStatementPaidFees');

/**
 * Entry summaries deleted from a statement (Q7, p. 28; MS p. 19): the
 * statement number, then up to four filer / entry / delete source groups of
 * 16 positions from 13. Delete source: ABI (the filer's SU) or CBP (Note 1).
 */
export const Q7: RecordDef = {
  id: 'Q7',
  name: 'StatementEntriesDeleted',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'Q7' },
    { name: 'statementNumber', start: 3, end: 12, class: 'AN', designation: 'M' },
    ...[0, 1, 2, 3].flatMap((i): FieldDef[] => {
      const at = 13 + i * 16;
      return [
        { name: `entryFilerCode${i + 1}`, start: at, end: at + 2, class: 'AN', designation: i === 0 ? 'M' : 'C' },
        { name: 'filler', start: at + 3, end: at + 4, class: 'S', designation: 'M' },
        { name: `entryNumber${i + 1}`, start: at + 5, end: at + 12, class: 'AN', designation: i === 0 ? 'M' : 'C' },
        { name: `deleteSource${i + 1}`, start: at + 13, end: at + 15, class: 'AN', designation: 'C' },
      ];
    }),
    { name: 'filler', start: 77, end: 80, class: 'S', designation: 'M' },
  ],
};

export const DELETE_SOURCES: Record<string, string> = {
  ABI: 'Deleted by the filer (statement update)',
  CBP: 'Deleted by CBP',
};

// ── MS: Periodic Monthly Statement ─────────────────────────

/** A periodic daily statement on the monthly statement (Q1, p. 7). */
export const MS_Q1: RecordDef = {
  id: 'Q1',
  name: 'MonthlyStatementPeriodicDaily',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'Q1' },
    { name: 'statementNumber', start: 3, end: 12, class: 'AN', designation: 'M' },
    { name: 'port', start: 13, end: 16, class: 'N', designation: 'M' },
    { name: 'filerCode', start: 17, end: 19, class: 'AN', designation: 'M' },
    { name: 'importerNumber', start: 20, end: 31, class: 'X', designation: 'C' },
    { name: 'printDate', start: 32, end: 37, class: 'N', designation: 'M' },
    /** The date CBP processed the RM. */
    { name: 'presentationDate', start: 38, end: 43, class: 'N', designation: 'M' },
    { name: 'duty', start: 44, end: 54, class: 'N', designation: 'C' },
    { name: 'tax', start: 55, end: 65, class: 'N', designation: 'C' },
    { name: 'filler', start: 66, end: 80, class: 'S', designation: 'M' },
  ],
};

/** Q2 (periodic daily), Q4 (monthly due), Q6 (monthly paid): AD, CVD, amount (pp. 8, 12, 16). */
const msAmounts = (id: 'Q2' | 'Q4' | 'Q6'): RecordDef => ({
  id,
  name: `MonthlyStatementAmounts${id}`,
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: id },
    { name: 'antidumping', start: 3, end: 13, class: 'N', designation: 'C' },
    { name: 'countervailing', start: 14, end: 24, class: 'N', designation: 'C' },
    { name: 'amount', start: 25, end: 35, class: 'N', designation: 'C' },
    { name: 'filler', start: 36, end: 80, class: 'S', designation: 'M' },
  ],
});
export const MS_Q2 = msAmounts('Q2');
export const MS_Q4 = msAmounts('Q4');
export const MS_Q6 = msAmounts('Q6');

/** Monthly statement totals: Q3 preliminary (p. 11), Q5 final (p. 15); identical layouts. */
const msTotals = (id: 'Q3' | 'Q5'): RecordDef => ({
  id,
  name: id === 'Q3' ? 'MonthlyStatementDueTotals' : 'MonthlyStatementPaidTotals',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: id },
    { name: 'statementNumber', start: 3, end: 12, class: 'AN', designation: 'M' },
    { name: 'printDate', start: 13, end: 18, class: 'N', designation: 'M' },
    { name: 'dueDate', start: 19, end: 24, class: 'N', designation: 'M' },
    { name: 'filerCode', start: 25, end: 27, class: 'AN', designation: 'M' },
    { name: 'importerNumber', start: 28, end: 39, class: 'X', designation: 'C' },
    { name: 'duty', start: 40, end: 50, class: 'N', designation: 'C' },
    { name: 'tax', start: 51, end: 61, class: 'N', designation: 'C' },
    { name: 'filler', start: 62, end: 80, class: 'S', designation: 'M' },
  ],
});
export const MS_Q3 = msTotals('Q3');
export const MS_Q5 = msTotals('Q5');

export const MS_QA = fees('QA', 'MonthlyStatementPeriodicDailyFees');
export const MS_QE = fees('QE', 'MonthlyStatementDueFees');
export const MS_QJ = fees('QJ', 'MonthlyStatementPaidFees');
