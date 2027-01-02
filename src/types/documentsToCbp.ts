import type { DisCertSent } from '@/api/client';

export interface DocumentToCbp {
  /** Made here: the same one twice is one send. */
  submissionId: string;
  documentId: string;
  label: string;
  agencies: string[];
  request: { kind: 'unsolicited' } | { kind: 'unknown' } | { kind: 'number'; id: string } | { kind: 'notice'; key: string };
  replaces?: string;
  /** Goes ahead of a correction, which then names it. */
  forCorrection?: true;
}

/** A notice in which CBP asks for a document. */
export interface CbpRequest {
  key: string;
  /** "the invoices", "a document for your correction". */
  what: string;
  number: string | null;
  label: string | null;
  /** CBP's own code for the document, when it is not one of ours. */
  otherType: string | null;
  /** YYYY-MM-DD */
  askedOn: string | null;
  /** Its keys before CBP sent it again. */
  before: string[];
  state: 'OPEN' | 'WAITING' | 'ANSWERED';
}
export interface DocumentPreview { fileName: string; fileBytes: number; entryNumber: string; action: 'ADD' | 'REPLACE'; messageBytes: number }

export interface SentDocument extends Pick<DisCertSent, 'id' | 'label' | 'state' | 'sendStatus' | 'cbpTexts' | 'createdAt'> {
  documentId: string | null;
  action: 'ADD' | 'REPLACE';
  labelName: string;
  agencies: string[];
  /** CBP's number, UNSOLICITED or UNKNOWN. */
  request: string;
  /** As CBP has it. */
  fileName: string;
  answered: boolean;
  by: string | null;
  canReplace: boolean;
  /** The next correction of the entry names it, or one did. */
  correction: 'NEXT' | 'NAMED' | null;
  /** One that takes its place goes with the next correction. */
  passesOn: boolean;
  /** The entry number it went under, when that is not the entry's any more. */
  otherNumber: string | null;
}
export interface EntryDocumentsToCbp {
  /** `agency`: whose document it is, when not CBP's. */
  labels: Array<{ label: string; name: string; agency: string | null }>;
  agencies: Array<{ code: string; name: string }>;
  /** Why nothing can be sent for this entry. */
  cannotSend: string | null;
  /** Why nothing can leave this server now; it can still be prepared. */
  closed: string | null;
  /** The newest first. */
  requests: CbpRequest[];
  /** The app can send CBP a correction of this entry's release. */
  canCorrect: boolean;
  sent: SentDocument[];
}
