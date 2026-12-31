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
  facts: { files?: string[]; note?: string; verdict?: string; event?: string; withWarnings?: number; sentAs?: string };
}

/** `whole`: nothing that happened to it is missing. */
export type FilingHistory = PageOf<HistoryLine> & { whole: boolean };
