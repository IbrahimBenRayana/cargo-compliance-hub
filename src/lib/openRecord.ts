/**
 * What this tab has open for editing. A save says which version it started
 * from, and the server refuses it when somebody else saved in between
 * (409 STALE_VERSION). Saves of one record run one after the other, so a tab
 * never overtakes itself. A save also names the tab: when it arrived but its
 * answer got lost, the next one is not mistaken for somebody else's.
 */
export interface Opened { version?: number; editor?: string }

const editor = crypto.randomUUID();
const versions = new Map<string, number | undefined>();
const lastSave = new Map<string, Promise<unknown>>();

/** Call when a screen fills its form from the record: this is the version the person sees. */
export function openedRecord(record: { id: string; version?: number }): void {
  versions.set(record.id, record.version);
}

/** What a save or an amendment of this record starts from; nothing when this tab did not open it. */
export function openedAs(id: string): Opened {
  const version = versions.get(id);
  return version === undefined ? {} : { version, editor };
}

/** What a send starts from: the version this screen shows. */
export const shownAs = (record?: { version?: number } | null): Opened => (record?.version === undefined ? {} : { version: record.version, editor });

export function saveRecord<T>(id: string, save: (opened: Opened) => Promise<T>, versionOf: (saved: T) => number | undefined): Promise<T> {
  const turn = (lastSave.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const saved = await save(openedAs(id));
    versions.set(id, versionOf(saved));
    return saved;
  });
  lastSave.set(id, turn);
  return turn;
}
