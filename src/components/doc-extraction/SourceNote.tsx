/** The note under a wizard field saying where its value was read (see sourceNotes.ts). */
import { createContext, useContext } from 'react';
import { NO_NOTES, type SourceNotes } from './sourceNotes';

const Notes = createContext<SourceNotes>(NO_NOTES);
export const SourceNotesProvider = Notes.Provider;

/** Under a field: where its value was read. Renders nothing for a field with no note. */
export function SourceNote({ path }: { path?: string }) {
  const note = useContext(Notes)[path ?? ''];
  if (!note) return null;
  return <p className="text-[12px] leading-snug text-muted-foreground">From the {note.charAt(0).toLowerCase() + note.slice(1)}</p>;
}
