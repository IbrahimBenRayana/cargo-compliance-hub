import type { DisCertSent } from '@/api/client';

export interface DocumentToCbp {
  /** Made here: the same one twice is one send. */
  submissionId: string;
  documentId: string;
  label: string;
  agencies: string[];
  request: { kind: 'unsolicited' } | { kind: 'unknown' } | { kind: 'number'; id: string };
  replaces?: string;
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
}
export interface EntryDocumentsToCbp {
  /** `agency`: whose document it is, when not CBP's. */
  labels: Array<{ label: string; name: string; agency: string | null }>;
  agencies: Array<{ code: string; name: string }>;
  /** Why nothing can be sent for this entry. */
  cannotSend: string | null;
  /** Why nothing can leave this server now; it can still be prepared. */
  closed: string | null;
  sent: SentDocument[];
}
