/**
 * When the entry summary is due after a release: within 10 working days after
 * the time of entry (19 CFR 142.12(b)), which is the release unless the filer
 * asked CBP for another moment (19 CFR 141.68(a)); we never ask.
 *
 * Counted in CBP's own days, Eastern time. The release day is day 0; weekends
 * and federal holidays do not count. One-off closures are not known here, so
 * the date can only be too early, never too late.
 */
import { isUsFederalHoliday } from '../../abi-engine/calendar/usFederalHolidays.js';

export const SUMMARY_WORKING_DAYS = 10;
const DAY_MS = 86_400_000;
const easternDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The Eastern calendar day of a moment, as YYYYMMDD. */
export const easternYmd = (at: Date): string => easternDay.format(at).replace(/-/g, '');

const asUtc = (ymd: string) => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))));
const nextDay = (ymd: string) => new Date(asUtc(ymd).getTime() + DAY_MS).toISOString().slice(0, 10).replace(/-/g, '');

function isWorkingDay(ymd: string): boolean {
  const weekday = asUtc(ymd).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isUsFederalHoliday(ymd);
}

/** YYYYMMDD: the last day on which the summary is on time. */
export function summaryDueDate(releasedAt: Date): string {
  let day = easternYmd(releasedAt);
  for (let left = SUMMARY_WORKING_DAYS; left > 0;) {
    day = nextDay(day);
    if (isWorkingDay(day)) left -= 1;
  }
  return day;
}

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
