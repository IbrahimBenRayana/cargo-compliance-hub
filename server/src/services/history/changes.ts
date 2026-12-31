/** What a save changed: each field with what stood there before and what stands there now. */
import { masked } from '../clients/clientRecords.js';
import { maskNumber } from '../clients/clients.js';

export interface Change { field: string; from?: unknown; to?: unknown }

/** More than this in one save (an imported invoice) is counted, not listed. */
const LISTED = 200;
const LONGEST = 500;

/** Fields that hold the number of a person or company, with or without dashes, wherever they are. */
const IDENTITY = /(^|\.)((importer|consignee|owner|buyer|seller)_?number|ior\.number|ior_?number|principalOnPoa|isffilernumber|bondholderid|ein|ssn)$|(tax_?payer_?id|tax_?id|carrier_?id|ein_?number|irs_?number|passport_?number)$/i;

const empty = (v: unknown) => v === null || v === undefined || v === '';
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Two ways to write nothing, or one object with its keys in another order, are the same. */
function same(a: unknown, b: unknown): boolean {
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObject(a) && isObject(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
  return a === b;
}

function shown(field: string, v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => shown(field, x));
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shown(`${field}.${k}`, x)]));
  if (typeof v === 'number' && IDENTITY.test(field)) return maskNumber(String(v));
  if (typeof v !== 'string') return v;
  const safe = IDENTITY.test(field) ? maskNumber(v) : masked(v);
  return safe.length > LONGEST ? `${safe.slice(0, LONGEST)}…` : safe;
}

function* compare(field: string, a: unknown, b: unknown): Generator<Change> {
  if (same(a, b)) return;
  const inside = field ? `${field}.` : '';
  if (isObject(a) && isObject(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) yield* compare(inside + k, a[k], b[k]);
  } else if (Array.isArray(a) && Array.isArray(b)) {
    // A line added at the top is one change, not a change of every line below it.
    const shorter = Math.min(a.length, b.length);
    let start = 0;
    while (start < shorter && same(a[start], b[start])) start += 1;
    let end = 0;
    while (end < shorter - start && same(a[a.length - 1 - end], b[b.length - 1 - end])) end += 1;
    for (let i = start; i < Math.max(a.length, b.length) - end; i += 1) yield* compare(`${inside}${i + 1}`, i < a.length - end ? a[i] : undefined, i < b.length - end ? b[i] : undefined);
  } else {
    yield { field, ...(!empty(a) && { from: shown(field, a) }), ...(!empty(b) && { to: shown(field, b) }) };
  }
}

/** Lines are numbered from 1, as on the screen. */
export function changesBetween(before: unknown, after: unknown): { list: Change[]; more: number } {
  const list: Change[] = [];
  let more = 0;
  for (const change of compare('', before, after)) {
    if (list.length < LISTED) list.push(change);
    else more += 1;
  }
  return { list, more };
}
