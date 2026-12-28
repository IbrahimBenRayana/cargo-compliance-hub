/**
 * The Shipments page names states the way the dashboard does: an ISF that has
 * gone out is "Sent", whatever CBP has or has not answered yet.
 */
import type { IconType } from '@/components/icons';
import { Ban, CheckCircle2, FilePen, PauseCircle, Send, XCircle } from '@/components/icons';
import type { Filing, ShipmentStatus } from '@/types/shipment';
import type { FilterTab } from '@/components/dashboard/FilterTabs';
import type { Tone } from '@/components/dashboard/tones';

export const STATUS: Record<ShipmentStatus, { word: string; tone: Tone; icon: IconType }> = {
  draft: { word: 'Draft', tone: 'calm', icon: FilePen },
  submitted: { word: 'Sent', tone: 'info', icon: Send },
  pending_cbp: { word: 'Sent', tone: 'info', icon: Send },
  accepted: { word: 'Accepted', tone: 'done', icon: CheckCircle2 },
  // Set when an amendment is sent; CBP's answer turns it back to accepted.
  amended: { word: 'Amendment sent', tone: 'info', icon: Send },
  rejected: { word: 'Rejected', tone: 'urgent', icon: XCircle },
  on_hold: { word: 'On hold', tone: 'soon', icon: PauseCircle },
  cancelled: { word: 'Cancelled', tone: 'calm', icon: Ban },
};

/** Any status the server sends, including one this build has not heard of. */
export const statusOf = (status: string) => STATUS[status as ShipmentStatus] ?? { word: status, tone: 'calm' as Tone, icon: FilePen };

export type Tab = 'all' | 'draft' | 'sent' | 'accepted' | 'rejected' | 'on_hold' | 'cancelled';

export const TABS: { key: Tab; label: string; statuses: ShipmentStatus[]; tone?: Tone }[] = [
  { key: 'all', label: 'All', statuses: [] },
  { key: 'draft', label: 'Drafts', statuses: ['draft'] },
  { key: 'sent', label: 'Sent', statuses: ['submitted', 'pending_cbp'], tone: 'info' },
  { key: 'accepted', label: 'Accepted', statuses: ['accepted', 'amended'], tone: 'done' },
  { key: 'rejected', label: 'Rejected', statuses: ['rejected'], tone: 'urgent' },
  { key: 'on_hold', label: 'On hold', statuses: ['on_hold'], tone: 'soon' },
  { key: 'cancelled', label: 'Cancelled', statuses: ['cancelled'] },
];

/** The server refuses a batch with more than this (POST /filings/bulk-submit). */
const MAX_SEND = 20;
/** Why this many drafts cannot be sent together, or null when they can. */
export const tooManyToSend = (n: number): string | null =>
  n > MAX_SEND ? `You can send up to ${MAX_SEND} at a time. Deselect ${n - MAX_SEND} to continue.` : null;

export const isTab = (v: string | null): v is Tab => TABS.some((t) => t.key === v);

/** A cutoff still matters while the ISF has not gone out or has to go again. */
export const cutoffMatters = (status: string) => status === 'draft' || status === 'rejected';

export function tabsWithCounts(byStatus: Record<string, number> | undefined): FilterTab<Tab>[] {
  const all = Object.values(byStatus ?? {}).reduce((a, b) => a + b, 0);
  return TABS.map((t) => ({
    key: t.key,
    label: t.label,
    tone: t.tone,
    count: t.key === 'all' ? all : t.statuses.reduce((n, s) => n + (byStatus?.[s] ?? 0), 0),
  }));
}

/** CBP holds this ISF and nothing sent about it is still unanswered. */
export const canAmend = (f: Pick<Filing, 'status' | 'cbpState' | 'pendingAction' | 'ccFilingId'>) =>
  !f.pendingAction && ((f.status === 'accepted' && (f.cbpState === 'ON_FILE' || !!f.ccFilingId))
    // Sent through CustomsCity, which never tells us CBP's answer: it can be amended again.
    || (f.status === 'amended' && !!f.ccFilingId));

export const NO_BILL = 'No bill number yet';

/** The shipment's own heading everywhere in the app: house bill, then master bill. */
export const refOf = (f: Pick<Filing, 'houseBol' | 'masterBol'>) => f.houseBol || f.masterBol || NO_BILL;

/**
 * Whether an ISF-10 still to be sent is past its cutoff. Without a lading date the
 * cutoff is an early estimate, so all it can say is "maybe". The ISF-5 is due on
 * another clock, which we do not compute.
 */
export function lateness(f: Pick<Filing, 'filingType' | 'status' | 'cutoff'>, now: number): 'late' | 'maybe' | null {
  if (f.filingType !== 'ISF-10' || !cutoffMatters(f.status) || !f.cutoff || new Date(f.cutoff.at).getTime() >= now) return null;
  return f.cutoff.basis === 'LADING' ? 'late' : 'maybe';
}
