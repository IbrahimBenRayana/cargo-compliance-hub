/** How the party book and product memory read what was typed. Lengths are those of the PG records it is sent in. */
import { z } from 'zod';
import { splitForContinuation } from '../../abi-engine/pga/builder.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { notEnglish } from '../../abi-engine/records/codec.js';
import { ISO_COUNTRY_CODES } from '../docExtraction/isoCountries.js';

const blank = (v: unknown) => (typeof v === 'string' ? v.trim() || null : v ?? null);

/** Whether the text, as it is sent, fits its field; `continued` when a PG60 can carry the rest. */
function fits(value: string, width: number, continued: boolean): boolean {
  const sent = wireText(value);
  if (!continued) return sent.length <= width;
  try {
    splitForContinuation(sent, width, '');
    return true;
  } catch {
    return false;
  }
}

/** Free text for a PG field `width` wide, stored in a column of `max`. */
const sendable = (width: number, max: number) => z.string().superRefine((v, ctx) => {
  const letters = notEnglish(wireText(v));
  if (letters) ctx.addIssue({ code: 'custom', message: letters });
  else if (v.length > max || !fits(v, width, max > width)) ctx.addIssue({ code: 'custom', message: max > width ? 'This is too long to send to FDA. Shorten it.' : `Use ${max} characters or fewer.` });
});
export const optional = (width: number, max: number) => z.preprocess(blank, sendable(width, max).nullable());
export const required = (width: number, max: number, missing: string) => z.preprocess((v) => blank(v) ?? '', sendable(width, max).refine((v) => v !== '', missing));

const COUNTRIES = new Set(ISO_COUNTRY_CODES);
const code = (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase() || null : v ?? null);
export const isCountry = (v: string) => COUNTRIES.has(v);
export const country = z.preprocess((v) => code(v) ?? '', z.string().refine(isCountry, 'Choose the country.'));
export const optionalCountry = z.preprocess(code, z.string().refine(isCountry, 'Choose the country.').nullable());
export const optionalCode = (pattern: RegExp, message: string) => z.preprocess(code, z.string().regex(pattern, message).nullable());
