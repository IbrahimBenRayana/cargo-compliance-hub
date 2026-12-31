/** CBP statements as the server shows them (server/src/services/cbp/statementsView.ts). Amounts are cents; null is "CBP left it blank". */
export type StatementKind = 'DAILY' | 'PERIODIC_DAILY' | 'PERIODIC_MONTHLY';

export interface StatementFee { classCode: string; label: string; cents: number }

export interface StatementSummary {
  id: string;
  statementNumber: string;
  kind: StatementKind;
  stage: 'PRELIMINARY' | 'FINAL';
  status: string;
  /** CBP sent it again with a different amount due or entries taken off. */
  changed: boolean;
  /** YYYY-MM-DD. */
  printDate: string | null;
  dueDate: string | null;
  amountDueCents: number | null;
  amountPaidCents: number | null;
  entries: number;
  onMonthly: { id: string; statementNumber: string; dueDate: string | null } | null;
  updatedAt: string;
}

export interface StatementEntryLine {
  id: string;
  entryNumber: string;
  abiDocumentId: string | null;
  importerNumber: string | null;
  entryType: string | null;
  brokerReference: string | null;
  dutyCents: number | null;
  taxCents: number | null;
  deferredTax: boolean | null;
  addCents: number | null;
  cvdCents: number | null;
  addIndicator: string | null;
  cvdIndicator: string | null;
  payIndicator: string | null;
  fees: StatementFee[];
  lineCents: number;
  deleted: boolean;
  deletedSource: string | null;
  /** Staff only. */
  orgName?: string | null;
}

/** The detail answer: `entries` is the list of lines here, not a count. */
export interface StatementRead extends Omit<StatementSummary, 'entries'> {
  filerCode: string | null;
  processingPort: string | null;
  entries: StatementEntryLine[];
  entriesCents: number | null;
  entriesAddUp: boolean | null;
  periodicDaily: Array<{ statementNumber: string; statementId: string | null; presentationDate: string | null; dutyCents: number | null; taxCents: number | null; amountCents: number | null; fees: StatementFee[] }>;
  /** Staff only. */
  environment?: string;
  orgName?: string | null;
  heldReason?: string | null;
  version?: number;
}

export interface EntryStatementLine extends StatementEntryLine {
  statementId: string;
  statementNumber: string;
  kind: StatementKind;
  stage: 'PRELIMINARY' | 'FINAL';
  status: string;
  changed: boolean;
  printDate: string | null;
}

export interface StaffStatementRow extends StatementSummary {
  held: boolean;
  heldReason: string | null;
  orgName: string | null;
  filerCode: string | null;
}
