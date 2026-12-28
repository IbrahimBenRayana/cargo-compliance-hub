import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * Shows an edit before the server has answered, so that a form opened again
 * in the meantime does not save the old value over it. While more saves of
 * the record are on their way their edits stay on screen, also when the record
 * is fetched again meanwhile; after the last one the screen shows what the
 * server has, also when it refused.
 */
interface Underway { saves: number; server: unknown; edits: Array<{ of: unknown; apply: (cached: never) => unknown }> }
const underway = new WeakMap<QueryClient, Map<string, Underway>>();

function recordsOf(client: QueryClient) {
  let records = underway.get(client);
  if (!records) {
    const made = new Map<string, Underway>();
    client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
      const record = made.get(JSON.stringify(event.query.queryKey));
      if (!record) return;
      // Fetched again: perhaps from before the save, so the edits go back on top.
      record.server = event.query.state.data;
      client.setQueryData(event.query.queryKey, record.edits.reduce((cached, e) => e.apply(cached as never), record.server));
    });
    underway.set(client, records = made);
  }
  return records;
}

export function optimisticSave<V, C, S>(client: QueryClient, how: {
  key: (v: V) => QueryKey;
  /** The cached record with the edit in it. */
  edit: (cached: C, v: V) => C;
  /** The cached record with what the server saved in it. */
  saved: (cached: C, saved: S) => C;
}) {
  const records = recordsOf(client);

  const ended = (v: V, answer: { saved?: S; refused?: true }) => {
    const key = how.key(v);
    const record = records.get(JSON.stringify(key));
    if (!record) return;
    if (answer.refused) record.edits = record.edits.filter((e) => e.of !== v);
    if (answer.saved && record.server) record.server = how.saved(record.server as C, answer.saved);
    if (--record.saves > 0) return;
    records.delete(JSON.stringify(key));
    if (record.server) client.setQueryData(key, record.server);
    client.invalidateQueries({ queryKey: key });
  };
  return {
    onMutate: async (v: V) => {
      const key = how.key(v);
      const record = records.get(JSON.stringify(key)) ?? { saves: 0, server: client.getQueryData(key), edits: [] };
      record.saves += 1;
      record.edits.push({ of: v, apply: (cached: C) => how.edit(cached, v) });
      records.set(JSON.stringify(key), record);
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<C>(key, (cached) => cached && how.edit(cached, v));
    },
    onSuccess: (saved: S, v: V) => ended(v, { saved }),
    onError: (_err: unknown, v: V) => ended(v, { refused: true }),
  };
}
