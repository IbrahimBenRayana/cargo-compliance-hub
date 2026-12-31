import type { PageOf } from './client';

export type HistoryKind = 'filing' | 'abi_document' | 'inbond_filing' | 'air_house_waybill';

export interface HistoryLine {
  id: string;
  at: string;
  by: string | null;
  /** Null on what is older than the full history. */
  via: 'APP' | 'API' | 'STAFF' | 'SYSTEM' | null;
  apiKey: string | null;
  action: string;
  changes: Array<{ field: string; from?: unknown; to?: unknown }>;
  more: number;
  about?: { kind: HistoryKind | 'client'; id: string; label: string | null };
  facts: {
    names?: string[]; note?: string; event?: string; withWarnings?: number; sentAs?: string;
    /** Of an approval: SEND, CORRECT, CANCEL, RELEASE or EVENT. */
    asked?: string;
    /** Of CBP's answer: its own kind (SX, SO), the send it answers, the verdict, and what CBP wrote about the filing. */
    answer?: string; answerTo?: { application: string; action: string }; verdict?: string; says?: string[];
  };
}

export type HistoryTopic = 'FILINGS' | 'APPROVALS' | 'DOCUMENTS' | 'CLIENTS' | 'TEAM' | 'SETTINGS';
/** `from` and `until` are moments; `until` itself is not included. */
export interface HistoryFilter { person?: string; topic?: HistoryTopic; from?: string; until?: string }
/** `next`: ask for what is older with it as `before`; null at the end. `total` only on the first page, and never more than 10,001. */
export interface CompanyHistory { data: HistoryLine[]; next: number | null; total: number | null }

/** `whole`: it was made after the full history began, so its changes are all here. */
export type FilingHistory = PageOf<HistoryLine> & { whole: boolean };
