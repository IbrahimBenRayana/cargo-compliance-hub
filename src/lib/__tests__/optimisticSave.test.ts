import { QueryClient } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { optimisticSave } from '../optimisticSave';

type Row = { name: string; note: string };
const key = ['row'];
const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData<Row>(key, { name: 'OLD', note: 'OLD' });
  const save = optimisticSave<Partial<Row>, Row, Partial<Row>>(client, { key: () => key, edit: (c, v) => ({ ...c, ...v }), saved: (c, s) => ({ ...c, ...s }) });
  const refetch = (row: Row) => client.fetchQuery({ queryKey: key, queryFn: async () => row, staleTime: 0 });
  return { client, save, refetch, shown: () => client.getQueryData<Row>(key) };
};

it('an answer from before the save does not put the old value back on screen', async () => {
  const { save, refetch, shown } = setup();
  await save.onMutate({ name: 'NEW' });
  await refetch({ name: 'OLD', note: 'SOMEBODY ELSE' });
  expect(shown()).toEqual({ name: 'NEW', note: 'SOMEBODY ELSE' });
  save.onSuccess({ name: 'NEW' }, { name: 'NEW' });
  expect(shown()).toEqual({ name: 'NEW', note: 'SOMEBODY ELSE' });
});

it('an edit that was refused is gone, also after such an answer', async () => {
  const { save, refetch, shown } = setup();
  const [refused, other] = [{ name: 'REFUSED' }, { note: 'NEW' }];
  await save.onMutate(refused);
  await save.onMutate(other);
  save.onError(new Error('no'), refused);
  await refetch({ name: 'OLD', note: 'OLD' });
  expect(shown()).toEqual({ name: 'OLD', note: 'NEW' });
  save.onSuccess({ note: 'NEW' }, other);
  expect(shown()).toEqual({ name: 'OLD', note: 'NEW' });
});
