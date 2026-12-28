/**
 * ISO 6346 container numbers: four letters (owner + category), six digits and
 * a check digit. The check digit catches almost every single-character
 * misread, which is why a container number that fails it is never filled.
 */

// A=10, then values skip multiples of 11 (11, 22, 33).
const LETTER_VALUES: Record<string, number> = {};
{
  let v = 10;
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    if (v % 11 === 0) v += 1;
    LETTER_VALUES[ch] = v;
    v += 1;
  }
}

/** Check digit for the first ten characters (4 letters + 6 digits), or null when they are malformed. */
export function containerCheckDigit(firstTen: string): number | null {
  const s = firstTen.toUpperCase();
  if (!/^[A-Z]{4}\d{6}$/.test(s)) return null;
  let sum = 0;
  for (let i = 0; i < 10; i += 1) {
    const ch = s[i];
    const value = i < 4 ? LETTER_VALUES[ch] : Number(ch);
    sum += value * 2 ** i;
  }
  return (sum % 11) % 10;
}

/** Spaces and dashes removed, upper case; null when it is not 4 letters + 7 digits. */
export function normalizeContainerNumber(raw: string): string | null {
  const s = raw.replace(/[\s\-/.]/g, '').toUpperCase();
  return /^[A-Z]{4}\d{7}$/.test(s) ? s : null;
}

export function isValidContainerNumber(raw: string): boolean {
  const s = normalizeContainerNumber(raw);
  if (!s) return false;
  return containerCheckDigit(s.slice(0, 10)) === Number(s[10]);
}
