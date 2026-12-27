import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * Shows an edit before the server has answered, so that a form opened again
 * in the meantime does not save the old value over it. While more saves of
 * the record are on their way their edits stay on screen; after the last one
 * the screen shows what the server has, also when it refused.
 */
const underway = new WeakMap<QueryClient, Map<string, { saves: number; server: unknown }>>();

export function optimisticSave<V, C, S>(client: QueryClient, how: {
  key: (v: V) => QueryKey;
  /** The cached record with the edit in it. */
  edit: (cached: C, v: V) => C;
  /** The cached record with what the server saved in it. */
  saved: (cached: C, saved: S) => C;
}) {
  if (!underway.has(client)) underway.set(client, new Map());
  const records = underway.get(client)!;

  const ended = (v: V, saved?: S) => {
    const key = how.key(v);
    const record = records.get(JSON.stringify(key));
    if (!record) return;
    if (saved && record.server) record.server = how.saved(record.server as C, saved);
    if (--record.saves > 0) return;
    records.delete(JSON.stringify(key));
    if (record.server) client.setQueryData(key, record.server);
    client.invalidateQueries({ queryKey: key });
  };
  return {
    onMutate: async (v: V) => {
      const key = how.key(v);
      const record = records.get(JSON.stringify(key)) ?? { saves: 0, server: client.getQueryData(key) };
      record.saves += 1;
      records.set(JSON.stringify(key), record);
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<C>(key, (cached) => cached && how.edit(cached, v));
    },
    onSuccess: (saved: S, v: V) => ended(v, saved),
    onError: (_err: unknown, v: V) => ended(v),
  };
}
