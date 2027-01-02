/**
 * Suggestions for an entry's statement dates (docs/specs/cbp-ach.md, D5).
 * Shown, never set on their own: the person chooses.
 *
 * - Print date: the 7th working day after the entry date, leaving three
 *   working days of the ten to authorize payment (19 CFR 24.25(c)(3)). After
 *   today, never a weekend or federal holiday, at most 90 days out.
 * - Statement month (types 6-8): the month after the entry month.
 *
 * The holidays are the server's (server/src/abi-engine/calendar/usFederalHolidays.ts),
 * copied so the app does not load server code; a test keeps them the same.
 */
function ymd(year: number, month: number, day: number): string {
  return `${year}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`;
}

function observed(year: number, month: number, day: number): string {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const shift = dow === 6 ? -1 : dow === 0 ? 1 : 0;
  const d = new Date(Date.UTC(year, month - 1, day + shift));
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** The nth given weekday (0 = Sunday) of a month; n = -1 means the last. */
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  if (n === -1) {
    const last = new Date(Date.UTC(year, month, 0));
    const back = (last.getUTCDay() - weekday + 7) % 7;
    return ymd(year, month, last.getUTCDate() - back);
  }
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return ymd(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
}

/** Observed federal holidays falling within the given calendar year. */
export function usFederalHolidays(year: number): string[] {
  const dates = [
    observed(year, 1, 1), // New Year's Day
    nthWeekday(year, 1, 1, 3), // Martin Luther King Jr. Day
    nthWeekday(year, 2, 1, 3), // Washington's Birthday
    nthWeekday(year, 5, 1, -1), // Memorial Day
    observed(year, 6, 19), // Juneteenth
    observed(year, 7, 4), // Independence Day
    nthWeekday(year, 9, 1, 1), // Labor Day
    nthWeekday(year, 10, 1, 2), // Columbus Day
    observed(year, 11, 11), // Veterans Day
    nthWeekday(year, 11, 4, 4), // Thanksgiving Day
    observed(year, 12, 25), // Christmas Day
    observed(year + 1, 1, 1), // next New Year's, observed Dec 31 when it is a Saturday
  ];
  return dates.filter((d) => d.startsWith(String(year))).sort();
}

/** True when the YYYYMMDD date is an observed US federal holiday. */
export function isUsFederalHoliday(yyyymmdd: string): boolean {
  return usFederalHolidays(Number(yyyymmdd.slice(0, 4))).includes(yyyymmdd);
}

const asUtc = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8))));
const dayOf = (at: Date) => ymd(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
const later = (d: string, days: number) => dayOf(new Date(asUtc(d).getTime() + days * 86_400_000));
export const isWorkingDay = (d: string) => { const w = asUtc(d).getUTCDay(); return w !== 0 && w !== 6 && !isUsFederalHoliday(d); };
const nextWorkingDay = (d: string) => { let day = later(d, 1); while (!isWorkingDay(day)) day = later(day, 1); return day; };

export const PRINT_DATE_WORKING_DAYS = 7;
const MOST_DAYS_OUT = 90;

/** YYYYMMDD, or null when no day fits. `today` is YYYYMMDD in Eastern time. */
export function suggestedPrintDate(entryDate: string | undefined, today: string): string | null {
  const from = entryDate && /^\d{8}$/.test(entryDate) ? entryDate : today;
  let day = from;
  for (let left = PRINT_DATE_WORKING_DAYS; left > 0; left -= 1) day = nextWorkingDay(day);
  if (day <= today) day = nextWorkingDay(today);
  return Math.round((asUtc(day).getTime() - asUtc(today).getTime()) / 86_400_000) <= MOST_DAYS_OUT ? day : null;
}

/** MM: the month after the entry's. */
export function suggestedStatementMonth(entryDate: string | undefined, today: string): string {
  const from = entryDate && /^\d{8}$/.test(entryDate) ? entryDate : today;
  return String((Number(from.slice(4, 6)) % 12) + 1).padStart(2, '0');
}

/** Today as YYYYMMDD in Eastern time, where CBP counts its days. */
export const easternToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).replace(/-/g, '');

/** "Tue, Jan 12". */
export const shownDay = (d: string) => asUtc(d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
