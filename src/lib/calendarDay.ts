/**
 * Dates without a time (sailing, lading, arrival) are stored as midnight UTC.
 * Read as an instant they fall on the day before in every U.S. time zone, so
 * these read the day itself, which is also what the ISF form shows.
 */
const DAY = 86_400_000;

/** The stored day as a local date, to show or to compare with one picked in a calendar. */
export function calendarDay(iso: string): Date {
  const d = new Date(iso);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** "Dec 20, 2025". Given `now`, the current year is left out: "Dec 20". */
export function formatDay(iso: string, now?: number): string {
  const d = calendarDay(iso);
  const short = now !== undefined && d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(short ? {} : { year: 'numeric' }) });
}

/** "in 2d", "today", "5d ago": only within a month, where the distance is what matters. */
export function daysAway(iso: string, now: number): string | null {
  const today = new Date(now);
  const days = Math.round((calendarDay(iso).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / DAY);
  if (Number.isNaN(days) || Math.abs(days) > 30) return null;
  if (days === 0) return 'today';
  return days > 0 ? `in ${days}d` : `${-days}d ago`;
}
