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
  facts: { names?: string[]; note?: string; verdict?: string; event?: string; withWarnings?: number; sentAs?: string };
}

export type HistoryTopic = 'FILINGS' | 'APPROVALS' | 'DOCUMENTS' | 'CLIENTS' | 'TEAM' | 'SETTINGS';
/** `from` and `until` are moments; `until` itself is not included. */
export interface HistoryFilter { person?: string; topic?: HistoryTopic; from?: string; until?: string }
/** `newest`: ask for the next pages with it, so that they do not shift. */
export type CompanyHistory = PageOf<HistoryLine> & { newest: number | null };

/** `whole`: nothing that happened to it is missing. */
export type FilingHistory = PageOf<HistoryLine> & { whole: boolean };
