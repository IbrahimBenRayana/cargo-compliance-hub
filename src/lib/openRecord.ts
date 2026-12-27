/**
 * What this tab has open for editing. A save says which version it started
 * from, and the server refuses it when somebody else saved in between
 * (409 STALE_VERSION). Saves of one record run one after the other, so a tab
 * never overtakes itself.
 */
const versions = new Map<string, number | undefined>();
const lastSave = new Map<string, Promise<unknown>>();

/** Call when a screen fills its form from the record: this is the version the person sees. */
export function openedRecord(record: { id: string; version?: number }): void {
  versions.set(record.id, record.version);
}

/** Saves with the version this tab has open; a tab that opened none saves without. */
export function saveRecord<T>(id: string, save: (version: number | undefined) => Promise<T>, versionOf: (saved: T) => number | undefined): Promise<T> {
  const turn = (lastSave.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const saved = await save(versions.get(id));
    versions.set(id, versionOf(saved));
    return saved;
  });
  lastSave.set(id, turn);
  return turn;
}
