/**
 * When the entry summary is due after a release: within 10 working days after
 * the time of entry (19 CFR 142.12(b)), which is the release unless the filer
 * asked CBP for another moment (19 CFR 141.68(a)); we never ask.
 *
 * Counted from the release date CBP names (SO60, codes 98 and 22), which is a
 * day and not a moment. CBP can change or remove that date, and the due date
 * has to follow it. The release day is day 0; weekends and federal holidays do
 * not count. One-off closures are not known here: they make it too early.
 */
import { isUsFederalHoliday } from '../../abi-engine/calendar/usFederalHolidays.js';

export const SUMMARY_WORKING_DAYS = 10;
const DAY_MS = 86_400_000;
const easternDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The Eastern calendar day of a moment, as YYYYMMDD. */
export const easternYmd = (at: Date): string => easternDay.format(at).replace(/-/g, '');

const asUtc = (ymd: string) => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))));
const isDay = (ymd: string) => /^\d{8}$/.test(ymd) && asUtc(ymd).toISOString().slice(0, 10).replace(/-/g, '') === ymd;

/** CBP's MMDDYY as YYYYMMDD. */
export function cbpDay(mmddyy: string): string | undefined {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(mmddyy.trim());
  const ymd = m ? `20${m[3]}${m[1]}${m[2]}` : '';
  return isDay(ymd) ? ymd : undefined;
}

/** The day (YYYYMMDD) that many calendar days later. */
export const laterDay = (ymd: string, days: number): string => new Date(asUtc(ymd).getTime() + days * DAY_MS).toISOString().slice(0, 10).replace(/-/g, '');
/** Calendar days from one day (YYYYMMDD) to another. */
export const daysBetween = (from: string, to: string): number => Math.round((asUtc(to).getTime() - asUtc(from).getTime()) / DAY_MS);
const nextDay = (ymd: string) => laterDay(ymd, 1);

function isWorkingDay(ymd: string): boolean {
  const weekday = asUtc(ymd).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isUsFederalHoliday(ymd);
}

/** The day (YYYYMMDD) that many working days later. The day itself is day 0. */
export function addWorkingDays(from: string, days: number): string {
  if (!isDay(from)) throw new Error(`Not a day: ${from}`);
  let day = from;
  for (let left = days; left > 0;) {
    day = nextDay(day);
    if (isWorkingDay(day)) left -= 1;
  }
  return day;
}

/** From and to YYYYMMDD: the last day on which the summary is on time. */
export const summaryDueDate = (releaseDay: string): string => addWorkingDays(releaseDay, SUMMARY_WORKING_DAYS);

/** A day (YYYYMMDD) as people read it: "Mar 15, 2027". */
export const shownDay = (ymd: string): string => asUtc(ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** The last moment of a day (YYYYMMDD) in Eastern time. */
export function endOfEasternDay(ymd: string): Date {
  const next = nextDay(ymd);
  // Midnight there is 04:00 UTC in summer and 05:00 in winter.
  const summer = new Date(asUtc(next).getTime() + 4 * 3_600_000);
  return new Date((easternYmd(summer) === next ? summer.getTime() : summer.getTime() + 3_600_000) - 1);
}

/** Whether it is a working day in Eastern time now. */
export const worksToday = (now: Date): boolean => isWorkingDay(easternYmd(now));

/** Working days left until the due date: 0 on the day itself, negative once late. */
export function workingDaysLeft(due: string, now: Date): number {
  const today = easternYmd(now);
  let count = 0;
  for (let day = today < due ? today : due, end = today < due ? due : today; day < end;) {
    day = nextDay(day);
    if (isWorkingDay(day)) count += 1;
  }
  // Late on a day that is no working day still is late.
  return today <= due ? count : -Math.max(count, 1);
}
