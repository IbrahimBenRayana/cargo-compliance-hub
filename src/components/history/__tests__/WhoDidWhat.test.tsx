import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { historyApi } from '@/api/client';
import type { FilingHistory, HistoryLine } from '@/types/history';
import { WhoDidWhat } from '../WhoDidWhat';

const line = (over: Partial<HistoryLine>): HistoryLine => ({ id: Math.random().toString(), at: '2026-12-30T10:00:00Z', by: 'Ann Broker', via: 'APP', apiKey: null, action: 'filing.updated', changes: [], more: 0, facts: {}, ...over });
const answer = (data: HistoryLine[], over: Partial<FilingHistory> = {}, totalPages = 1): FilingHistory => ({ data, whole: true, pagination: { page: 1, pageSize: 20, total: data.length, totalPages }, ...over });
const read = vi.spyOn(historyApi, 'filing');
beforeEach(() => { read.mockReset(); });
const show = () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WhoDidWhat kind="filing" id="f1" /></QueryClientProvider>);
  return screen.getByRole('button', { name: 'Who did what' });
};

it('is read only when it is opened, and says who changed what', async () => {
  read.mockResolvedValue(answer([line({ changes: [{ field: 'vessel_name', from: 'OLD', to: 'NEW' }] })]));
  const button = show();
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(button);
  const row = await screen.findByRole('listitem');
  for (const words of ['Filing changed', 'Ann Broker', 'Vessel']) expect(within(row).getByText(words)).toBeVisible();
  expect(row).toHaveTextContent('Was OLDNow NEW');
  expect(screen.queryByText(/older than the full history/)).toBeNull();
});

it('folds a long save away and counts all of it', async () => {
  read.mockResolvedValue(answer([line({ changes: Array.from({ length: 6 }, (_, i) => ({ field: `commodities.${i + 1}.htsCode`, to: '1' })), more: 1200 })]));
  fireEvent.click(show());
  expect(await screen.findByText('1,206 changes')).toBeVisible();
});

it('says when earlier changes can be missing, on the last page only', async () => {
  read.mockResolvedValue(answer([line({})], { whole: false }, 2));
  fireEvent.click(show());
  await screen.findByRole('listitem');
  expect(screen.queryByText(/older than the full history/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(await screen.findByText(/older than the full history/)).toBeVisible();
  expect(read).toHaveBeenLastCalledWith('filing', 'f1', 2);
});

it('says when it could not be loaded, and tries again', async () => {
  read.mockRejectedValueOnce(new Error('no')).mockResolvedValue(answer([]));
  fireEvent.click(show());
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Nothing is recorded yet.')).toBeVisible();
});
