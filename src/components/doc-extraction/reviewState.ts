/**
 * Document extraction: the review step's state, as plain data. What is ticked
 * to begin with, what may be ticked at all, and what Apply hands on.
 *
 * Only a value the server marked Filled starts ticked. Everything else waits
 * for the user: nothing is chosen for them.
 */
import type { AcceptedValue } from '@/lib/extractionApply';
import type { Extraction, ExtractionDecision, ExtractionField } from '@/types/extraction';
import { describeField } from './fields';

export interface ReviewRow {
  path: string;
  /** What the form would receive. */
  value: string;
  checked: boolean;
  /** The user typed over the value. */
  edited: boolean;
  /** Which candidate the value came from, when it came from one. */
  chosen: number | null;
  /** What the form already holds here; '' when the field is free to take a value. */
  onForm: string;
  /** Left unticked because the party or cargo line it belongs to is a different one on the form. */
  heldBack: boolean;
}

/**
 * The party or cargo line a field belongs to: "seller", "commodities[2]".
 * Its parts go on the form together or wait for the user together, so half of
 * one company's address never lands on another company.
 */
export function unitOf(path: string): string | null {
  if (path === 'consigneeName') return 'consigneeAddress';
  return /^(\w+(?:\[\d+\])?)\.\w+$/.exec(path)?.[1] ?? null;
}

/** Looks up what the form holds at a path (see `formValue`). */
export type OnForm = (path: string, value: string) => string;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The form holds a different value here: it stays unless the row is ticked. */
export const differsFromForm = (row: ReviewRow) => row.onForm !== '' && row.value.trim() !== '' && !same(row.onForm, row.value);
/** The form already holds this very value. */
export const alreadyOnForm = (row: ReviewRow) => row.onForm !== '' && same(row.onForm, row.value);

export type ReviewRows = Record<string, ReviewRow>;

/** Fields worth a row: anything with a value or a printed candidate. The rest is in the missing list. */
export const reviewable = (fields: ExtractionField[]) => fields.filter((f) => f.state !== 'not_found' || f.candidates.length > 0);

/** Longer than the form takes here: it cannot be applied until it is shortened. */
export function tooLong(path: string, value: string): { length: number; max: number } | null {
  const max = describeField(path).maxLength;
  return max && value.length > max ? { length: value.length, max } : null;
}

export function initialRows(extraction: Pick<Extraction, 'fields'>, onForm: OnForm = () => ''): ReviewRows {
  const rows: ReviewRows = {};
  for (const f of reviewable(extraction.fields)) {
    const value = f.state === 'filled' || f.state === 'check' ? f.value ?? '' : '';
    // For a conflict, what the form holds is compared with whichever value the user goes on to pick.
    const row: ReviewRow = { path: f.path, value, edited: false, checked: false, heldBack: false, chosen: value && f.candidates.length > 0 ? 0 : null, onForm: onForm(f.path, value || (f.candidates[0]?.value ?? '')) };
    // A conflict or a refused value starts empty and unticked. A value too long for the form cannot start ticked.
    // Nor can one that would replace what the form already holds: that is the user's call.
    // A value the form already holds is ticked whatever its state: using it changes nothing, and it keeps its source.
    row.checked = !!value && !tooLong(f.path, value) && ((f.state === 'filled' && !differsFromForm(row)) || alreadyOnForm(row));
    rows[f.path] = row;
  }
  // Where the form holds a different party or line, none of the document's parts start ticked.
  const different = new Set(Object.values(rows).filter(differsFromForm).map((r) => unitOf(r.path)).filter(Boolean));
  for (const row of Object.values(rows)) {
    if (row.checked && !alreadyOnForm(row) && different.has(unitOf(row.path))) Object.assign(row, { checked: false, heldBack: true });
  }
  return rows;
}

/** Whether a row may be ticked as it stands. */
export const canApply = (row: ReviewRow) => row.value.trim() !== '' && !tooLong(row.path, row.value);

export function toggle(rows: ReviewRows, path: string, checked: boolean): ReviewRows {
  const row = rows[path];
  if (!row || (checked && !canApply(row))) return rows;
  return { ...rows, [path]: { ...row, checked } };
}

/** Typing a value is a decision to use it: the row becomes ticked while the value can be applied. */
export function edit(rows: ReviewRows, path: string, value: string): ReviewRows {
  const row = rows[path];
  if (!row) return rows;
  const next = { ...row, value, edited: true, chosen: null };
  return { ...rows, [path]: { ...next, checked: canApply(next) } };
}

/** Picking one of the printed values. */
export function choose(rows: ReviewRows, field: ExtractionField, index: number): ReviewRows {
  const candidate = field.candidates[index];
  const row = rows[field.path];
  if (!candidate || !row) return rows;
  const next = { ...row, value: candidate.value, edited: false, chosen: index };
  return { ...rows, [field.path]: { ...next, checked: canApply(next) } };
}

export function counts(extraction: Pick<Extraction, 'fields'>, rows: ReviewRows) {
  const fields = reviewable(extraction.fields);
  const over = (f: ExtractionField) => !!rows[f.path] && !!tooLong(f.path, rows[f.path].value);
  return {
    ticked: fields.filter((f) => rows[f.path]?.checked).length,
    /** Rows where the form's own value stands because the row is not ticked. */
    keptOnForm: fields.filter((f) => rows[f.path] && !rows[f.path].checked && differsFromForm(rows[f.path])).length,
    filled: fields.filter((f) => f.state === 'filled').length,
    check: fields.filter((f) => f.state === 'check' && f.reason !== 'TOO_LONG' && !over(f)).length,
    /** Longer than the form takes as the value stands now: waiting to be shortened. Falls as the user shortens them. */
    tooLong: fields.filter(over).length,
    conflict: fields.filter((f) => f.state === 'conflict').length,
    notFound: fields.filter((f) => f.state === 'not_found').length,
  };
}

/** What Apply puts on the form: ticked rows only. Ticking a row whose field holds something else is the choice to replace it. */
export function acceptedValues(rows: ReviewRows): AcceptedValue[] {
  return Object.values(rows).filter((r) => r.checked && canApply(r))
    .map((r) => ({ path: r.path, value: r.value.trim(), ...(differsFromForm(r) ? { replace: true } : {}) }));
}

/** What the server records: per field, whether its value was used as read, changed, or left. Never the values. */
export function decisions(rows: ReviewRows): ExtractionDecision[] {
  return Object.values(rows).map((r) => ({ path: r.path, action: !r.checked ? 'rejected' : r.edited ? 'edited' : 'accepted' }));
}
