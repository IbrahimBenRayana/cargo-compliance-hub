/**
 * PF (Daily / Periodic Daily Statement) and MS (Periodic Monthly Statement)
 * parser. docs/specs/cbp-ach.md, task 1. Record layouts: ./recordDefs.ts.
 *
 * Order within a block (Daily Statement p. 9, PMS p. 6): detail groupings
 * (Q1, Q2, QA x5) up to 2,000, then the preliminary totals (Q3, Q4, QE x5),
 * then, on a final statement only, the paid totals (Q5, Q6, QJ x5), then Q7
 * deletions. A Q1 after totals opens the next statement.
 *
 * Pure and never throws: anything it cannot read becomes a `problems` line,
 * and a statement is only returned once its Q3 gives it a number. Amounts
 * are integer cents; a blank amount is undefined, never 0, so a missing total
 * can never be paid as $0.
 */
import { parseBatch } from '../envelope/batch.js';
import { parseRecord, type ParsedRecord, type RecordDef } from '../records/codec.js';
import {
  MS_Q1, MS_Q2, MS_Q3, MS_Q4, MS_Q5, MS_Q6, MS_QA, MS_QE, MS_QJ,
  PF_Q1, PF_Q2, PF_Q3, PF_Q4, PF_Q5, PF_Q6, PF_QA, PF_QE, PF_QJ, Q7,
} from './recordDefs.js';

export interface StatementFee {
  /** CBP fee accounting class code, e.g. 499, 501. */
  classCode: string;
  cents: number;
}

/** Q3+Q4+QE (preliminary) or Q5+Q6+QJ (final). */
export interface StatementTotals {
  importerNumber?: string;
  dutyCents?: number;
  taxCents?: number;
  /** PF only. */
  deferredTaxCents?: number;
  addCents?: number;
  cvdCents?: number;
  /** Total amount due (Q4) or paid (Q6). Undefined when CBP left it blank. */
  amountCents?: number;
  /** PF only. */
  reconInterestCents?: number;
  revenueEntries?: number;
  nonRevenueEntries?: number;
  fees: StatementFee[];
}

export interface StatementEntry {
  port?: string;
  entryFilerCode: string;
  entryNumber: string;
  importerNumber?: string;
  printDate?: string;
  dutyCents?: number;
  taxCents?: number;
  deferredTax?: boolean;
  brokerReference?: string;
  consolidated: boolean;
  clientBranch?: string;
  entryType?: string;
  addCents?: number;
  cvdCents?: number;
  /** 2, 3, 5 daily; 6, 7, 8 periodic daily. */
  paymentTypeIndicator?: string;
  /** Y: payment due. N: not in the Q4 total. */
  payIndicator?: string;
  /** N: covered by bond, not in the Q4 total. */
  cvdIndicator?: string;
  addIndicator?: string;
  teamNumber?: string;
  reconInterestCents?: number;
  fees: StatementFee[];
}

/** A periodic daily statement listed on a periodic monthly statement (MS Q1, Q2, QA). */
export interface PeriodicDailyOnMonthly {
  statementNumber: string;
  port?: string;
  filerCode?: string;
  importerNumber?: string;
  printDate?: string;
  /** MMDDYY the RM was processed. */
  presentationDate?: string;
  dutyCents?: number;
  taxCents?: number;
  addCents?: number;
  cvdCents?: number;
  amountCents?: number;
  fees: StatementFee[];
}

export interface DeletedEntry {
  statementNumber: string;
  entryFilerCode: string;
  entryNumber: string;
  /** ABI (the filer's SU) or CBP. */
  source?: string;
}

export interface Statement {
  statementNumber: string;
  kind: 'DAILY' | 'PERIODIC_DAILY' | 'PERIODIC_MONTHLY';
  /** FINAL when CBP sent the paid totals (Q5, Q6). */
  stage: 'PRELIMINARY' | 'FINAL';
  /** MMDDYY. */
  printDate?: string;
  /** MS only, MMDDYY. */
  dueDate?: string;
  filerCode?: string;
  /** PF only. */
  processingPort?: string;
  /** Always present once returned: CBP repeats it on the final. */
  preliminary?: StatementTotals;
  final?: StatementTotals;
  /** PF only. */
  entries: StatementEntry[];
  /** MS only. */
  periodicDaily: PeriodicDailyOnMonthly[];
  deleted: DeletedEntry[];
}

export interface StatementBatch {
  application: 'PF' | 'MS' | string;
  batchRejected: boolean;
  statements: Statement[];
  problems: string[];
}

/** 11N, two implied decimals, to integer cents. Blank or not all digits: undefined. */
export function statementAmountCents(raw: string | undefined): number | undefined {
  const s = raw?.trim();
  if (!s || !/^\d+$/.test(s)) return undefined;
  return Number(s);
}

const yes = (v: string | undefined) => (v === 'Y' ? true : v === 'N' ? false : undefined);

function feesOf(rec: ParsedRecord, problems: string[]): StatementFee[] {
  const out: StatementFee[] = [];
  for (let i = 1; i <= 5; i++) {
    const classCode = rec.values[`feeClass${i}`];
    const raw = rec.values[`feeAmount${i}`];
    if (!classCode && !raw) continue;
    const cents = statementAmountCents(raw);
    if (!classCode || cents === undefined) {
      problems.push(`${rec.def.id} fee ${i}: class '${classCode ?? ''}' with amount '${raw ?? ''}' was left out`);
      continue;
    }
    out.push({ classCode, cents });
  }
  return out;
}

interface Open {
  entries: StatementEntry[];
  periodicDaily: PeriodicDailyOnMonthly[];
  number?: string;
  printDate?: string;
  dueDate?: string;
  filerCode?: string;
  processingPort?: string;
  preliminary?: StatementTotals;
  final?: StatementTotals;
  deleted: DeletedEntry[];
  /** Which totals group the next Q4/Q6/QE/QJ belongs to. */
  phase: 'detail' | 'due' | 'paid' | 'deleted';
}

const fresh = (): Open => ({ entries: [], periodicDaily: [], deleted: [], phase: 'detail' });

const PF_DEFS: Record<string, RecordDef> = { Q1: PF_Q1, Q2: PF_Q2, QA: PF_QA, Q3: PF_Q3, Q4: PF_Q4, QE: PF_QE, Q5: PF_Q5, Q6: PF_Q6, QJ: PF_QJ, Q7 };
const MS_DEFS: Record<string, RecordDef> = { Q1: MS_Q1, Q2: MS_Q2, QA: MS_QA, Q3: MS_Q3, Q4: MS_Q4, QE: MS_QE, Q5: MS_Q5, Q6: MS_Q6, QJ: MS_QJ, Q7 };

function kindOf(monthly: boolean, open: Open): Statement['kind'] {
  if (monthly) return 'PERIODIC_MONTHLY';
  return open.entries.some((e) => ['6', '7', '8'].includes(e.paymentTypeIndicator ?? '')) ? 'PERIODIC_DAILY' : 'DAILY';
}

function totalsFrom(rec: ParsedRecord, monthly: boolean): StatementTotals {
  const v = rec.values;
  return {
    ...(v.importerNumber && { importerNumber: v.importerNumber.trim() }),
    dutyCents: statementAmountCents(v.duty),
    taxCents: statementAmountCents(v.tax),
    ...(!monthly && { deferredTaxCents: statementAmountCents(v.deferredTax) }),
    fees: [],
  };
}

function amountsInto(t: StatementTotals, rec: ParsedRecord, monthly: boolean): void {
  const v = rec.values;
  t.addCents = statementAmountCents(v.antidumping);
  t.cvdCents = statementAmountCents(v.countervailing);
  t.amountCents = statementAmountCents(v.amount);
  if (!monthly) {
    t.reconInterestCents = statementAmountCents(v.reconInterest);
    const rev = statementAmountCents(v.revenueEntries);
    const non = statementAmountCents(v.nonRevenueEntries);
    if (rev !== undefined) t.revenueEntries = rev;
    if (non !== undefined) t.nonRevenueEntries = non;
  }
}

function parseBlock(lines: string[], monthly: boolean, problems: string[]): Statement[] {
  const defs = monthly ? MS_DEFS : PF_DEFS;
  const done: Statement[] = [];
  let open = fresh();
  let orphanDetail = false;

  const close = () => {
    if (open.number) {
      done.push({
        statementNumber: open.number,
        kind: kindOf(monthly, open),
        stage: open.final ? 'FINAL' : 'PRELIMINARY',
        ...(open.printDate && { printDate: open.printDate }),
        ...(open.dueDate && { dueDate: open.dueDate }),
        ...(open.filerCode && { filerCode: open.filerCode }),
        ...(open.processingPort && { processingPort: open.processingPort }),
        ...(open.preliminary && { preliminary: open.preliminary }),
        ...(open.final && { final: open.final }),
        entries: open.entries,
        periodicDaily: open.periodicDaily,
        deleted: open.deleted,
      });
    } else if (open.entries.length || open.periodicDaily.length) {
      orphanDetail = true;
    }
    open = fresh();
  };

  for (const line of lines) {
    if (line.trim() === '') continue;
    const id = line.slice(0, 2);
    const def = defs[id];
    if (!def) {
      problems.push(`record '${id.trim()}' is not in the statement chapters`);
      continue;
    }
    const rec = parseRecord(def, line);
    const v = rec.values;

    switch (id) {
      case 'Q1': {
        if (open.phase !== 'detail') close();
        if (monthly) {
          if (!v.statementNumber) { problems.push('MS Q1 without a periodic daily statement number was left out'); break; }
          open.periodicDaily.push({
            statementNumber: v.statementNumber,
            port: v.port,
            filerCode: v.filerCode,
            ...(v.importerNumber && { importerNumber: v.importerNumber.trim() }),
            printDate: v.printDate,
            presentationDate: v.presentationDate,
            dutyCents: statementAmountCents(v.duty),
            taxCents: statementAmountCents(v.tax),
            fees: [],
          });
        } else {
          if (!v.entryFilerCode || !v.entryNumber) { problems.push('Q1 without an entry number was left out'); break; }
          open.entries.push({
            port: v.port,
            entryFilerCode: v.entryFilerCode,
            entryNumber: v.entryNumber,
            ...(v.importerNumber && { importerNumber: v.importerNumber.trim() }),
            printDate: v.printDate,
            dutyCents: statementAmountCents(v.duty),
            taxCents: statementAmountCents(v.tax),
            ...(yes(v.deferredTax) !== undefined && { deferredTax: yes(v.deferredTax) }),
            ...(v.brokerReference && { brokerReference: v.brokerReference.trim() }),
            consolidated: v.consolidated === 'C',
            ...(v.clientBranch && { clientBranch: v.clientBranch }),
            entryType: v.entryType,
            fees: [],
          });
        }
        break;
      }
      case 'Q2': {
        if (monthly) {
          const d = open.periodicDaily.at(-1);
          if (!d || open.phase !== 'detail') { problems.push('MS Q2 without its Q1 was left out'); break; }
          d.addCents = statementAmountCents(v.antidumping);
          d.cvdCents = statementAmountCents(v.countervailing);
          d.amountCents = statementAmountCents(v.amount);
        } else {
          const e = open.entries.at(-1);
          if (!e || open.phase !== 'detail' || e.entryNumber !== v.entryNumber || e.entryFilerCode !== v.entryFilerCode) {
            problems.push(`Q2 for entry '${v.entryFilerCode ?? ''}${v.entryNumber ?? ''}' does not follow its Q1 and was left out`);
            break;
          }
          e.addCents = statementAmountCents(v.antidumping);
          e.cvdCents = statementAmountCents(v.countervailing);
          e.paymentTypeIndicator = v.paymentTypeIndicator;
          if (v.payIndicator) e.payIndicator = v.payIndicator;
          if (v.countervailingIndicator) e.cvdIndicator = v.countervailingIndicator;
          if (v.antidumpingIndicator) e.addIndicator = v.antidumpingIndicator;
          if (v.teamNumber) e.teamNumber = v.teamNumber;
          const interest = statementAmountCents(v.reconInterest);
          if (interest !== undefined) e.reconInterestCents = interest;
        }
        break;
      }
      case 'QA': {
        const target = monthly ? open.periodicDaily.at(-1) : open.entries.at(-1);
        if (!target || open.phase !== 'detail') { problems.push('QA without its Q1 was left out'); break; }
        target.fees.push(...feesOf(rec, problems));
        break;
      }
      case 'Q3': {
        if (open.phase !== 'detail') close();
        open.number = v.statementNumber;
        open.printDate = v.printDate;
        open.filerCode = v.filerCode;
        if (monthly) open.dueDate = v.dueDate;
        else open.processingPort = v.processingPort;
        open.preliminary = totalsFrom(rec, monthly);
        open.phase = 'due';
        break;
      }
      case 'Q5': {
        if (open.phase !== 'due' || v.statementNumber !== open.number) {
          problems.push(`final totals (Q5) for statement '${v.statementNumber ?? ''}' do not follow its preliminary totals and were left out`);
          break;
        }
        open.final = totalsFrom(rec, monthly);
        open.phase = 'paid';
        break;
      }
      case 'Q4':
      case 'Q6': {
        const t = id === 'Q4' ? (open.phase === 'due' ? open.preliminary : undefined) : (open.phase === 'paid' ? open.final : undefined);
        if (!t) { problems.push(`${id} out of order was left out`); break; }
        amountsInto(t, rec, monthly);
        break;
      }
      case 'QE':
      case 'QJ': {
        const t = id === 'QE' ? (open.phase === 'due' ? open.preliminary : undefined) : (open.phase === 'paid' ? open.final : undefined);
        if (!t) { problems.push(`${id} out of order was left out`); break; }
        t.fees.push(...feesOf(rec, problems));
        break;
      }
      case 'Q7': {
        if (!open.number) { problems.push('Q7 before any statement totals was left out'); break; }
        open.phase = 'deleted';
        for (let i = 1; i <= 4; i++) {
          const entryFilerCode = v[`entryFilerCode${i}`];
          const entryNumber = v[`entryNumber${i}`];
          if (!entryFilerCode || !entryNumber) continue;
          const source = v[`deleteSource${i}`];
          open.deleted.push({ statementNumber: v.statementNumber ?? open.number, entryFilerCode, entryNumber, ...(source && { source }) });
        }
        break;
      }
    }
  }
  close();
  if (orphanDetail) problems.push('entries with no statement totals (Q3) were left out');
  return done;
}

/** Parse a PF or MS batch. Never throws. */
export function parseStatementBatch(lines: string[]): StatementBatch {
  const problems: string[] = [];
  try {
    const batch = parseBatch(lines);
    const application = (batch.appId ?? '').trim();
    const monthly = application === 'MS';
    if (application && application !== 'PF' && application !== 'MS') {
      problems.push(`application '${application}' is not a statement`);
    }
    const statements = batch.blocks.flatMap((b) => parseBlock(b.transactionLines, monthly, problems));
    return { application, batchRejected: batch.rejected, statements, problems };
  } catch (err) {
    problems.push(`could not be read: ${err instanceof Error ? err.message : String(err)}`);
    return { application: '', batchRejected: false, statements: [], problems };
  }
}
