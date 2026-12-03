/**
 * Document extraction: the contract between the pipeline, the API and the
 * evaluation harness (docs/specs/document-extraction.md).
 *
 * A field ends in exactly one of four states. Only `filled` reaches the form
 * ticked; everything else waits for the user.
 */

export type FilingType = 'ISF-10' | 'ISF-5';

export type FieldState = 'filled' | 'check' | 'conflict' | 'not_found';

/** Why a field is not filled. Code turns these into the sentences the user reads. */
export type ReasonCode =
  | 'NOT_LOCATED'
  | 'NO_LABEL'
  | 'ROLE_ASSUMED'
  | 'RULE_FAILED'
  /** Read correctly, and longer than the ISF form takes: offered for the user to shorten. */
  | 'TOO_LONG'
  | 'UNREADABLE_ELSEWHERE'
  | 'NOT_VISIBLE'
  | 'NOT_IN_DOCUMENTS'
  | 'NEVER_READ';

/** A box on a page, in page fractions: [left, top, right, bottom], each 0..1. */
export type Box = [number, number, number, number];

export interface SourceRef {
  documentId: string;
  /** 1-based. */
  page: number;
  /** The label as printed next to the value ("Consignee", "HS Code"). */
  label: string;
  boxes: Box[];
}

export interface Candidate {
  /** Normalised, ready for the wizard form. */
  value: string;
  /** The text exactly as it appears on the page. */
  asPrinted: string;
  source: SourceRef;
}

export interface FieldResult {
  /** Wizard form path: "seller.name", "commodities[2].htsCode", "containers[0].number". */
  path: string;
  state: FieldState;
  /** Present for filled and check. */
  value?: string;
  reason?: ReasonCode;
  /** The validator's own message when reason is RULE_FAILED or TOO_LONG. */
  ruleMessage?: string;
  /** One for filled/check (more when several assumed roles are offered); two or more for conflict. */
  candidates: Candidate[];
}

export interface InputDocument {
  id: string;
  fileName: string;
  mime: string;
  bytes: Buffer;
}

export interface ExtractionOutput {
  fields: FieldResult[];
  /** Fixed notice codes per document id (e.g. TEXT_ADDRESSED_TO_SOFTWARE). */
  notices: Record<string, string[]>;
  usage?: { inputTokens: number; outputTokens: number; pages: number; /** Pages read by OCR (scans and photos). */ ocrPages?: number };
  /** What each file turned out to be. */
  documents?: Array<{ id: string; kind: string; pages: number }>;
  /** ISF elements that are not Filled, with why. */
  missing?: Array<{ element: string; reason: ReasonCode; usualSource: string }>;
  /** Shipment-level checks between documents, shown as notices. */
  crossChecks?: Array<{ code: string; ok: boolean; values: string[] }>;
}

/** What the evaluation harness runs: the real pipeline, or a stand-in. */
export type Extractor = (
  documents: InputDocument[],
  opts: { filingType: FilingType; userId?: string; model?: string },
  /** The evaluation's stand-in for OCR, when it uses one. */
  hooks?: { ocr?: (image: Buffer, mime: 'image/png' | 'image/jpeg' | 'image/webp', page: { documentId: string; number: number }) => Promise<Array<{ text: string; box: Box }>> },
) => Promise<ExtractionOutput>;
