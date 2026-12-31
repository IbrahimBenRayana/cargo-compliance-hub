/**
 * FDA's import refusals, read from its Data Dashboard API
 * (docs/specs/fda-pga.md, "Past refusals of a firm"). FDA answers with a
 * status of its own inside the body: 400 is success, 412 is no rows. Every
 * answer is held against FDA's own total, so rows are never missing silently.
 */
import { z } from 'zod';

const URL = 'https://api-datadashboard.fda.gov/v1/import_refusals';
/** The most rows FDA sends at once. */
const MOST = 5000;
const DAYS = 14;
const DAY = 86_400_000;

export interface Refusal {
  fei: string;
  firmName: string;
  nameKey: string;
  city: string | null;
  country: string;
  product: string | null;
  refusedOn: Date;
  /** The entry the refused line was on. */
  entry: string;
}

/** FDA's answer for these days, both included. */
export type Ask = (from: string, to: string) => Promise<unknown>;

export class RefusalsError extends Error {}

const LEGAL = new Set((
  'CO COMPANY CORP CORPORATION INC INCORPORATED LTD LIMITED LTDA LIMITADA LLC LLP LP PLC PTE PTY PVT PRIVATE PT TBK SDN BHD CV UD SA SAS SRL SARL SPA SL SLU SAC SAA CA ' +
  'AG AB AS ASA OY OYJ APS KG KGAA GMBH MBH EK NV BV BVBA KK EIRL EURL JSC OJSC SRO DOO KFT THE AND ET Y E DE'
).split(' '));
/** Legal forms that are words of their own elsewhere. */
const LEGAL_PHRASES = /\b(JOINT STOCK|(SP|SPOLKA) ZOO)\b/g;
/** Letters that do not come apart into a letter and an accent. */
const LETTERS: Record<string, string> = { Ø: 'O', Ł: 'L', Đ: 'D', Æ: 'AE', Œ: 'OE', Þ: 'TH', ı: 'I' };

/** A firm name as it is compared: without case, accents, punctuation and legal forms. */
export function nameKey(name: string): string {
  const text = name.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').toUpperCase().replace(/[ØŁĐÆŒÞı]/g, (c) => LETTERS[c]).replace(/['’`]/g, '')
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')
    // S.A., S. A. and S/A: letters on their own are one word.
    .replace(/(?<![^ ])\p{L}(?: \p{L})+(?![^ ])/gu, (s) => s.replace(/ /g, ''));
  const own = text.replace(LEGAL_PHRASES, ' ').split(' ').filter((w) => w && !LEGAL.has(w));
  return (own.length > 0 ? own.join(' ') : text).slice(0, 200);
}

/** FDA writes a number of the firm with or without zeros before it. */
export const plainFei = (fei: string) => fei.trim().replace(/^0+/, '');
export const entryOf = (shipmentId: string) => shipmentId.split('/')[0].trim().slice(0, 40);

const text = (max: number) => z.string().nullish().transform((v) => v?.replace(/\s+/g, ' ').trim().slice(0, max) || null);
const rowSchema = z.object({
  FEINumber: z.string().transform(plainFei).pipe(z.string().regex(/^\d{1,10}$/)),
  FirmName: z.string().trim().min(1),
  City: text(100),
  CountryCode: z.string().trim().regex(/^[A-Z]{2}$/),
  ProductCodeDescription: text(200),
  RefusalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/).transform((v) => v.slice(0, 10)),
  ShipmentID: z.string().trim().min(1),
});
const answerSchema = z.union([
  z.object({ statuscode: z.literal(412) }).transform(() => ({ total: 0, rows: [] })),
  z.object({ statuscode: z.literal(400), totalrecordcount: z.number().int(), result: z.array(z.unknown()) }).transform((a) => ({ total: a.totalrecordcount, rows: a.result })),
]);

const iso = (d: Date) => d.toISOString().slice(0, 10);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Rows without a firm number, name, country or date: this part of them is FDA's own gaps, more is a change in its answers. */
const UNUSABLE = 0.005;

/** FDA publishes a refusal up to some weeks after it: only the last days may have none. */
const LATE_DAYS = 30;

type Day = z.output<typeof rowSchema>;

/**
 * Every refusal from one day to another, both included, or an error. `pause`
 * is between requests: one at a time, and no hurry. `gaps`: two weeks without
 * a refusal are believed, for tests with a few rows.
 */
export async function readRefusals(ask: Ask, first: Date, last: Date, { pause = 500, gaps = false }: { pause?: number; gaps?: boolean } = {}): Promise<{ rows: Refusal[]; unusable: number }> {
  const found: Refusal[] = [];
  let unusable = 0;

  /** The rows of these days, or null when there are more than FDA sends at once. */
  async function once(a: string, b: string, empty: boolean): Promise<Day[] | null> {
    const parsed = answerSchema.safeParse(await ask(a, b));
    if (!parsed.success) throw new RefusalsError(`FDA's answer for ${a} to ${b} is not one we know.`);
    const { total, rows } = parsed.data;
    if (total > MOST && a !== b) return null;
    if (rows.length !== total) throw new RefusalsError(`FDA has ${total} refusals for ${a} to ${b} and sent ${rows.length}.`);
    if (total === 0 && !empty) throw new RefusalsError(`FDA gave no refusals for ${a} to ${b}.`);
    const usable = rows.flatMap((raw) => { const row = rowSchema.safeParse(raw); return row.success ? [row.data] : []; });
    const stray = usable.find((r) => r.RefusalDate < a || r.RefusalDate > b);
    if (stray) throw new RefusalsError(`FDA sent a refusal of ${stray.RefusalDate} for ${a} to ${b}.`);
    unusable += rows.length - usable.length;
    return usable;
  }

  async function days(from: Date, to: Date, empty: boolean): Promise<void> {
    let rows: Day[] | null = null;
    for (let attempt = 1; ; attempt++) {
      try { rows = await once(iso(from), iso(to), empty); break; } catch (err) {
        if (attempt === 3) throw err;
        await wait(pause * 10 * attempt);
      }
    }
    await wait(pause);
    if (!rows) {
      const middle = new Date(from.getTime() + Math.floor((to.getTime() - from.getTime()) / DAY / 2) * DAY);
      await days(from, middle, true);
      await days(new Date(middle.getTime() + DAY), to, true);
      return;
    }
    for (const r of rows) {
      const firmName = r.FirmName.replace(/\s+/g, ' ').slice(0, 200);
      found.push({ fei: r.FEINumber, firmName, nameKey: nameKey(firmName), city: r.City, country: r.CountryCode, product: r.ProductCodeDescription, refusedOn: new Date(`${r.RefusalDate}T00:00:00Z`), entry: entryOf(r.ShipmentID) });
    }
  }

  for (let from = first.getTime(); from <= last.getTime(); from += DAYS * DAY) {
    const to = Math.min(from + (DAYS - 1) * DAY, last.getTime());
    await days(new Date(from), new Date(to), gaps || to > last.getTime() - LATE_DAYS * DAY);
  }
  const all = found.length + unusable;
  if (unusable > all * UNUSABLE) throw new RefusalsError(`${unusable} of ${all} refusals have no usable firm number, name, country or date.`);
  return { rows: found, unusable };
}

/** Asks FDA itself. The key goes to FDA only, and is in no error text. */
export function askFda(user: string, key: string): Ask {
  return async (from, to) => {
    // fetch would repeat it in its own error.
    if (/[^\x21-\x7e]/.test(user + key)) throw new RefusalsError('FDA_DASHBOARD_USER or FDA_DASHBOARD_KEY has a space or a line break in it.');
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization-User': user, 'Authorization-Key': key },
      body: JSON.stringify({
        start: 1, rows: MOST, sort: 'RefusalDate', sortorder: 'ASC', returntotalcount: true,
        filters: { RefusalDateFrom: [from], RefusalDateTo: [to] },
        columns: ['FEINumber', 'FirmName', 'City', 'CountryCode', 'ProductCodeDescription', 'RefusalDate', 'ShipmentID'],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new RefusalsError(`FDA's refusals API answered HTTP ${res.status}.`);
    return res.json();
  };
}
