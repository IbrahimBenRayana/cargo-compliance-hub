/** How statements read on every screen. */
import type { Tone } from '@/components/dashboard/tones';
import type { StatementKind } from '@/types/statement';

export const usd = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '—' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** A CBP date (YYYY-MM-DD) as "Jan 14, 2027". */
export function day(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export const KIND: Record<StatementKind, { name: string; short: string }> = {
  DAILY: { name: 'Daily statement', short: 'Daily' },
  PERIODIC_DAILY: { name: 'Periodic daily statement', short: 'Periodic daily' },
  PERIODIC_MONTHLY: { name: 'Periodic monthly statement', short: 'Periodic monthly' },
};

/** Preliminary waits on payment; final is CBP's proof of payment. */
export const stageTone = (stage: string): Tone => (stage === 'FINAL' ? 'done' : 'soon');

