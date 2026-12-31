import type { HistoryKind } from './history';

export interface FilingDocument {
  id: string;
  fileName: string;
  fileType: string;
  fileSizeBytes: number;
  documentType: string;
  createdAt: string;
  uploadedBy: { firstName: string | null; lastName: string | null; email: string } | null;
  /** The filing it hangs on: an entry shows those of its ISF as well. */
  on: { kind: HistoryKind; id: string };
  /** Sent to CBP itself: it can only be replaced. */
  atCbp?: boolean;
  replaced: { at: string; reason: string } | null;
}
export interface FilingDocuments {
  /** Something of this filing went to CBP before: nothing can be removed. */
  sent: boolean;
  /** Five years from the entry, the arrival, or the last thing known. */
  keepUntil: { on: string; from: 'entry' | 'arrival' | 'sent' } | null;
  data: FilingDocument[];
}
