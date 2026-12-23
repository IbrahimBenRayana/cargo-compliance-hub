/**
 * Where a value now on the form was read. A note is shown only for a value the
 * user accepted in the review and has not changed since: it is found again by
 * comparing what the form holds with what the document printed, so nothing has
 * to be tracked while the user types, and an edited field loses its note.
 */
import { useRef } from 'react';
import { formValue, sameValue, type ExtractionFormShape } from '@/lib/extractionApply';
import type { Extraction, ExtractionDecision } from '@/types/extraction';
import { sourceLine } from './fields';

/** Form path to "Commercial invoice, page 1". */
export type SourceNotes = Record<string, string>;

export const NO_NOTES: SourceNotes = Object.freeze({});

export function sourceNotes(
  extraction: Pick<Extraction, 'fields' | 'documents'> | undefined, decisions: ExtractionDecision[] | undefined, form: ExtractionFormShape,
): SourceNotes {
  if (!extraction || !decisions?.length) return NO_NOTES;
  const accepted = new Set(decisions.filter((d) => d.action === 'accepted').map((d) => d.path));
  const notes: SourceNotes = {};
  for (const field of extraction.fields) {
    if (!accepted.has(field.path)) continue;
    if (/^containers\[\d+\]\.number$/.test(field.path)) {
      // A container goes wherever the form had room, so it is found by its number, not its position.
      for (const candidate of field.candidates) {
        const at = form.containers.findIndex((c) => sameValue(c.number, candidate.value));
        if (at >= 0) notes[`containers[${at}].number`] = sourceLine(candidate, extraction.documents);
      }
      continue;
    }
    const held = formValue(form, field.path);
    const from = held === '' ? undefined : field.candidates.find((c) => sameValue(c.value, held));
    if (from) notes[field.path] = sourceLine(from, extraction.documents);
  }
  return notes;
}

/** The same object while the notes say the same thing, so fields do not re-render on every keystroke. */
export function useStableNotes(notes: SourceNotes): SourceNotes {
  const last = useRef(notes);
  const keys = Object.keys(notes);
  if (keys.length !== Object.keys(last.current).length || keys.some((k) => last.current[k] !== notes[k])) last.current = notes;
  return last.current;
}
