/** Document extraction: what the server returns (docs/specs/document-extraction.md, "API"). */

export type ExtractionFilingType = 'ISF-10' | 'ISF-5';
export type ExtractionStatus = 'queued' | 'reading' | 'ready' | 'failed';
export type FieldState = 'filled' | 'check' | 'conflict' | 'not_found';

export type ReasonCode =
  | 'NOT_LOCATED' | 'NO_LABEL' | 'ROLE_ASSUMED' | 'RULE_FAILED' | 'TOO_LONG' | 'UNREADABLE_ELSEWHERE'
  | 'NOT_VISIBLE' | 'NOT_IN_DOCUMENTS' | 'NEVER_READ';

/** A box on a page, in page fractions: left, top, right, bottom. */
export type SourceBox = [number, number, number, number];

export interface ExtractionCandidate {
  /** Normalised, ready for the form. */
  value: string;
  /** The text exactly as printed. */
  asPrinted: string;
  source: { documentId: string; page: number; label: string; boxes: SourceBox[] };
}

export interface ExtractionField {
  /** Wizard form path: "seller.name", "commodities[2].htsCode". */
  path: string;
  state: FieldState;
  value?: string;
  reason?: ReasonCode;
  ruleMessage?: string;
  candidates: ExtractionCandidate[];
}

export interface ExtractionDocument {
  id: string;
  fileName: string;
  pages: number;
  type: 'bill_of_lading_house' | 'bill_of_lading_master' | 'bill_of_lading' | 'commercial_invoice' | 'packing_list' | 'other' | 'not_read';
}

/** Enough to recognise a review in a list: none of what it read. */
export interface ExtractionSummary {
  id: string;
  status: ExtractionStatus;
  filingType: ExtractionFilingType;
  filingId: string | null;
  /** When it was applied to its filing; null while it belongs to none. */
  appliedAt: string | null;
  createdAt: string;
  documents: ExtractionDocument[];
}

export interface Extraction extends ExtractionSummary {
  failure: string | null;
  /** What was decided per field when it was last applied. Never values. */
  decisions: ExtractionDecision[];
  fields: ExtractionField[];
  /** Fixed notice codes per document id. */
  notices: Record<string, string[]>;
  missing: Array<{ element: string; reason: ReasonCode; usualSource: string }>;
  crossChecks: Array<{ code: string; ok: boolean; values: string[] }>;
  usage?: { user: { used: number; limit: number }; organization: { used: number; limit: number } };
}

export interface ExtractionDecision {
  path: string;
  action: 'accepted' | 'edited' | 'rejected';
}
