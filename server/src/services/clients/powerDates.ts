/**
 * How long a power of attorney lasts. One from a partnership is valid for at
 * most two years from the day it was signed (19 CFR 141.34). Any other lasts
 * until the date it states, or until it is revoked.
 */
/** unsure: over two years old, and nobody said whether the client is a partnership. */
export type PowerStatus = 'unsure' | 'valid' | 'ending' | 'expired' | 'revoked';
interface Dates { signedOn: Date; expiresOn: Date | null; revokedOn: Date | null }

const DAY = 86_400_000;
export const SOON_DAYS = 60;
export const asDay = (d: Date) => d.toISOString().slice(0, 10);
export const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY);

/** The date in Washington, at midnight UTC like every date column. */
export const today = (now = new Date()) => new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now));

function twoYearsOn(signed: Date) {
  const d = new Date(signed);
  d.setUTCFullYear(d.getUTCFullYear() + 2);
  // Signed on February 29: two years on there is none.
  if (d.getUTCMonth() !== signed.getUTCMonth()) d.setUTCDate(0);
  return d;
}

/** Its last valid day, if it has one, and whether the two-year limit sets it. */
export function lastDay({ signedOn, expiresOn }: Dates, legalForm: string | null): { on: Date; twoYearLimit: boolean } | null {
  const limit = legalForm === 'PARTNERSHIP' ? twoYearsOn(signedOn) : null;
  if (limit && (!expiresOn || limit < expiresOn)) return { on: limit, twoYearLimit: true };
  return expiresOn && { on: expiresOn, twoYearLimit: false };
}

export function statusOf(power: Dates, legalForm: string | null, on = today()): PowerStatus {
  if (power.revokedOn) return 'revoked';
  const last = lastDay(power, legalForm);
  const left = last ? daysBetween(on, last.on) : Infinity;
  if (left < 0) return 'expired';
  if (!legalForm && twoYearsOn(power.signedOn) < on) return 'unsure';
  return left <= SOON_DAYS ? 'ending' : 'valid';
}
