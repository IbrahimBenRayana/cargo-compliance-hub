/**
 * Paying a statement: RM (ACH Debit Authorization/Entry Summary
 * Presentation, input PT) and PZ (CBP's answer, E0 + E1).
 * docs/specs/cbp-ach.md, task 2. Source: CATAIR "ACH Debit Authorization/
 * Entry Summary Presentation", v9, Apr 17 2025 (docs/abi-engine/specs/
 * statements/ach-debit-authorization-v9-2025-04.pdf), pp. 9-14.
 *
 * Pure: builds and reads records, sends nothing. A PT authorizes CBP to
 * debit the payer's bank through Pay.gov; we never see or hold the bank
 * details, only CBP's payer unit number (PUN).
 *
 * The PUN is sensitive. It appears in the PT line and in the PZ echo, so
 * neither may be logged, put in an error message, a webhook, the public API
 * or AI context. Errors here name the field, never its value.
 */
import { parseBatch } from '../envelope/batch.js';
import { parseRecord, RecordCodecError, writeRecord, type CodecIssue, type RecordDef } from '../records/codec.js';

/** PT input record (p. 9). */
export const PT_INPUT: RecordDef = {
  id: 'PT',
  name: 'AchDebitAuthorization',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'PT' },
    /** Sensitive. Space fill for ACH Credit (periodic daily, $0 daily). */
    { name: 'payerUnitNumber', start: 3, end: 8, class: 'SN', designation: 'C' },
    { name: 'paymentType', start: 9, end: 10, class: 'N', designation: 'M' },
    { name: 'statementFilerCode', start: 11, end: 13, class: 'AN', designation: 'M' },
    { name: 'filler', start: 14, end: 14, class: 'S', designation: 'M' },
    { name: 'statementNumber', start: 15, end: 24, class: 'AN', designation: 'M' },
    /** Must equal the statement total; sent even when zero. */
    { name: 'paymentAmount', start: 25, end: 34, class: 'N', designation: 'M' },
    { name: 'negationCode', start: 35, end: 35, class: 'A', designation: 'C' },
    { name: 'negationDate', start: 36, end: 41, class: 'D', designation: 'C' },
    { name: 'filler', start: 42, end: 80, class: 'S', designation: 'M' },
  ],
};

/** PZ condition reference (p. 12). Text 26-80 per Note 1, Table 1. */
export const PZ_E0: RecordDef = {
  id: 'E0',
  name: 'AchConditionReference',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'E0' },
    { name: 'filler', start: 3, end: 3, class: 'S', designation: 'M' },
    /** STMTNO, DTBILL or SMRYNO. */
    { name: 'referenceDataTypeCode', start: 4, end: 9, class: 'AN', designation: 'M' },
    { name: 'filler', start: 10, end: 10, class: 'S', designation: 'M' },
    { name: 'occurrencePosition', start: 11, end: 16, class: 'N', designation: 'M' },
    { name: 'filler', start: 17, end: 17, class: 'S', designation: 'M' },
    { name: 'refIdConstant', start: 18, end: 24, class: 'X', designation: 'M' },
    { name: 'filler', start: 25, end: 25, class: 'S', designation: 'M' },
    { name: 'referenceDataText', start: 26, end: 80, class: 'X', designation: 'M' },
  ],
};

/** PZ condition/disposition (p. 13). */
export const PZ_E1: RecordDef = {
  id: 'E1',
  name: 'AchConditionDisposition',
  fields: [
    { name: 'controlIdentifier', start: 1, end: 2, class: 'AN', designation: 'M', constant: 'E1' },
    /** Space: not final. A: accepted. R: rejected. */
    { name: 'dispositionTypeCode', start: 3, end: 3, class: 'AN', designation: 'M' },
    /** F fatal, I informational, space none. */
    { name: 'severityCode', start: 4, end: 4, class: 'AN', designation: 'M' },
    { name: 'conditionCode', start: 5, end: 7, class: 'AN', designation: 'M' },
    { name: 'reasonCode', start: 8, end: 10, class: 'AN', designation: 'C' },
    { name: 'narrativeText', start: 11, end: 50, class: 'AN', designation: 'M' },
    { name: 'filerCode', start: 51, end: 53, class: 'AN', designation: 'C' },
    { name: 'filler', start: 54, end: 55, class: 'S', designation: 'M' },
    { name: 'statementNumber', start: 56, end: 65, class: 'AN', designation: 'C' },
    { name: 'filler', start: 66, end: 68, class: 'S', designation: 'C' },
    { name: 'dateAccepted', start: 69, end: 74, class: 'N', designation: 'C' },
    { name: 'filler', start: 75, end: 80, class: 'S', designation: 'M' },
  ],
};

// ── Building the PT ────────────────────────────────────────

export interface PaymentAuthorizationInput {
  /** 01 periodic daily, 02 daily. 03-05 are not built (spec D3). */
  paymentType: '01' | '02';
  method: 'ACH_DEBIT' | 'ACH_CREDIT';
  /** Sensitive. Required for ACH Debit; absent for ACH Credit. */
  payerUnitNumber?: string;
  /** The customer's filer code, never ours (spec D7). The caller enforces D7. */
  statementFilerCode: string;
  statementNumber: string;
  /** The statement total from CBP, never typed by a person. */
  amountCents: number;
  /** MMDDYY. Present only to negate an accepted authorization, same day. */
  negationDate?: string;
}

const MAX_AMOUNT_CENTS = 9_999_999_999;
const MMDDYY = /^(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])[0-9]{2}$/;

function check(input: PaymentAuthorizationInput): CodecIssue[] {
  const issues: string[] = [];
  const t = input.paymentType as string;
  if (t !== '01' && t !== '02') {
    issues.push(`payment type '${t}' is not supported; only 01 (periodic daily) and 02 (daily) statements`);
  }
  if (input.method === 'ACH_DEBIT') {
    if (!/^\d{6}$/.test(input.payerUnitNumber ?? '')) issues.push('ACH Debit needs the 6-digit payer unit number CBP assigned');
  } else if (input.payerUnitNumber !== undefined && input.payerUnitNumber !== '') {
    issues.push('an ACH Credit authorization carries no payer unit number');
  } else if (t === '02' && input.amountCents !== 0) {
    issues.push('an ACH Credit payer authorizes only periodic daily statements and $0 daily statements');
  }
  if (!/^[A-Z0-9]{3}$/.test(input.statementFilerCode)) issues.push('statement filer code must be 3 letters or digits');
  if (!/^[A-Z0-9]{10}$/.test(input.statementNumber)) issues.push('statement number must be 10 letters or digits');
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 0 || input.amountCents > MAX_AMOUNT_CENTS) {
    issues.push(`amount must be whole cents from 0 to ${MAX_AMOUNT_CENTS}`);
  }
  if (input.negationDate !== undefined && !MMDDYY.test(input.negationDate)) issues.push('negation date must be MMDDYY');
  return issues.map((message) => ({ record: PT_INPUT.name, field: 'input', message }));
}

/**
 * One 80-character PT line. Throws RecordCodecError naming fields only.
 * The line carries the PUN: keep it out of logs.
 */
export function buildPaymentAuthorization(input: PaymentAuthorizationInput): string {
  const issues = check(input);
  if (issues.length > 0) throw new RecordCodecError(issues);
  return writeRecord(PT_INPUT, {
    payerUnitNumber: input.method === 'ACH_DEBIT' ? input.payerUnitNumber : undefined,
    paymentType: input.paymentType,
    statementFilerCode: input.statementFilerCode,
    statementNumber: input.statementNumber,
    paymentAmount: String(input.amountCents),
    negationCode: input.negationDate ? 'Y' : undefined,
    negationDate: input.negationDate,
  });
}

// ── Reading the PZ ─────────────────────────────────────────

export interface PaymentCondition {
  disposition?: 'A' | 'R';
  /** F fatal, I informational. */
  severity?: string;
  code?: string;
  /** CBP internal. */
  reason?: string;
  narrative?: string;
  filerCode?: string;
  statementNumber?: string;
  /** MMDDYY. */
  dateAccepted?: string;
}

export interface PaymentAnswer {
  /** Which PT in the block this answers (1-based), from E0. */
  occurrence?: number;
  /** STMTNO, DTBILL or SMRYNO. */
  referenceType?: string;
  statementNumber?: string;
  /** Sensitive: CBP's echo of the PT. */
  payerUnitNumber?: string;
  paymentType?: string;
  amountCents?: number;
  /** NO_DISPOSITION: no E1 said A or R. Never treat as paid. */
  outcome: 'ACCEPTED' | 'REJECTED' | 'NO_DISPOSITION';
  dateAccepted?: string;
  conditions: PaymentCondition[];
}

export interface PaymentAnswerBatch {
  application: string;
  batchRejected: boolean;
  answers: PaymentAnswer[];
  problems: string[];
}

const blank = (s: string) => (s.trim() === '' ? undefined : s.trim());

/** Read Table 1's reference text (positions 26-80 of the E0). */
function referenceFrom(raw: string, type: string | undefined): Partial<PaymentAnswer> {
  const at = (start: number, end: number) => blank(raw.slice(start - 1, end));
  const amount = at(48, 57);
  return {
    ...(type === 'SMRYNO' ? { statementNumber: at(26, 36) } : { statementNumber: at(26, 35) }),
    payerUnitNumber: at(38, 43),
    paymentType: at(45, 46),
    amountCents: amount && /^\d+$/.test(amount) ? Number(amount) : undefined,
  };
}

function settle(a: PaymentAnswer, index: number, problems: string[]): void {
  const accepted = a.conditions.some((c) => c.disposition === 'A');
  const rejected = a.conditions.some((c) => c.disposition === 'R');
  if (accepted && rejected) {
    problems.push(`answer ${a.occurrence ?? index + 1} for statement '${a.statementNumber ?? ''}' is both accepted and rejected; read as rejected`);
  }
  a.outcome = rejected ? 'REJECTED' : accepted ? 'ACCEPTED' : 'NO_DISPOSITION';
  const date = a.conditions.find((c) => c.disposition === 'A' && c.dateAccepted)?.dateAccepted;
  if (a.outcome === 'ACCEPTED' && date) a.dateAccepted = date;
}

const clean = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Parse a PZ batch. Never throws. */
export function parsePaymentAnswer(lines: string[]): PaymentAnswerBatch {
  const problems: string[] = [];
  try {
    const batch = parseBatch(lines);
    const application = (batch.appId ?? '').trim();
    if (application && application !== 'PZ') problems.push(`application '${application}' is not a PZ answer`);
    const answers: PaymentAnswer[] = [];

    for (const block of batch.blocks) {
      let current: PaymentAnswer | undefined;
      for (const line of block.transactionLines) {
        if (line.trim() === '') continue;
        const id = line.slice(0, 2);
        if (id === 'E0') {
          const v = parseRecord(PZ_E0, line).values;
          const occurrence = v.occurrencePosition && /^\d+$/.test(v.occurrencePosition) ? Number(v.occurrencePosition) : undefined;
          current = clean({
            occurrence,
            referenceType: v.referenceDataTypeCode,
            ...referenceFrom(line.padEnd(80, ' '), v.referenceDataTypeCode),
            outcome: 'NO_DISPOSITION' as const,
            conditions: [],
          });
          answers.push(current);
        } else if (id === 'E1') {
          const v = parseRecord(PZ_E1, line).values;
          const d = v.dispositionTypeCode?.trim();
          const condition: PaymentCondition = clean({
            disposition: d === 'A' || d === 'R' ? d : undefined,
            severity: blank(v.severityCode ?? ''),
            code: blank(v.conditionCode ?? ''),
            reason: blank(v.reasonCode ?? ''),
            narrative: blank(v.narrativeText ?? ''),
            filerCode: v.filerCode,
            statementNumber: v.statementNumber,
            dateAccepted: v.dateAccepted,
          });
          if (!current) {
            current = clean({ statementNumber: condition.statementNumber, outcome: 'NO_DISPOSITION' as const, conditions: [] as PaymentCondition[] });
            answers.push(current);
          }
          current.conditions.push(condition);
        } else {
          problems.push(`record '${id.trim()}' is not in the PZ answer`);
        }
      }
    }
    answers.forEach((a, i) => settle(a, i, problems));
    return { application, batchRejected: batch.rejected, answers, problems };
  } catch (err) {
    problems.push(`could not be read: ${err instanceof Error ? err.message : String(err)}`);
    return { application: '', batchRejected: false, answers: [], problems };
  }
}

/**
 * Which echoed fields differ from what we sent. Names only, never values,
 * so the result is safe to log. Empty means the answer is ours.
 */
export function compareAnswerToAuthorization(answer: PaymentAnswer, sent: PaymentAuthorizationInput): string[] {
  const diffs: string[] = [];
  if (answer.statementNumber !== sent.statementNumber) diffs.push('statement number');
  if (answer.paymentType !== undefined && answer.paymentType !== sent.paymentType) diffs.push('payment type');
  const sentPun = sent.method === 'ACH_DEBIT' ? sent.payerUnitNumber : undefined;
  if ((answer.payerUnitNumber ?? undefined) !== (sentPun || undefined)) diffs.push('payer unit number');
  if (answer.amountCents !== sent.amountCents) diffs.push('amount');
  return diffs;
}
