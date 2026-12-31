import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import { beforeEach, expect, it, vi } from 'vitest';
import { historyApi } from '@/api/client';
import type { CompanyHistory, HistoryLine } from '@/types/history';
import { ActivitySettings } from '../ActivitySettings';

const line = (id: string): HistoryLine => ({ id, at: '2026-12-30T10:00:00Z', by: 'Ann Broker', via: 'APP', apiKey: null, action: 'filing.updated', changes: [], more: 0, facts: {}, about: { kind: 'filing', id: 'f1', label: 'HOUSE1' } });
const answer = (data: HistoryLine[], next: number | null = null, total: number | null = data.length): CompanyHistory => ({ data, next, total });
const company = vi.spyOn(historyApi, 'company');
const people = vi.spyOn(historyApi, 'people');
let saved: Blob[];
beforeEach(() => {
  company.mockReset().mockImplementation(async ({ before }) => (before === undefined ? answer([line('a')], 50, 61) : before === 50 ? answer([line('b')], 20, null) : answer([line('c')], null, null)));
  people.mockReset().mockResolvedValue({ data: [{ id: 'p1', name: 'Ann Broker' }] });
  saved = [];
  URL.createObjectURL = vi.fn((b: Blob) => { saved.push(b); return 'blob:x'; }) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
const show = (seesAll = true) => render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ActivitySettings seesAll={seesAll} /></QueryClientProvider></MemoryRouter>);

it('lists what was done with a link to the filing, and a filter starts at the first page', async () => {
  show();
  expect(await screen.findByRole('link', { name: 'ISF HOUSE1' })).toHaveAttribute('href', '/shipments/f1');
  expect(screen.getByText('61 actions')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Newer' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Older' }));
  await waitFor(() => expect(company).toHaveBeenLastCalledWith(expect.objectContaining({ before: 50 })));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Older' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Older' }));
  expect(await screen.findByText('Page 3')).toBeVisible();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Older' })).toBeDisabled());
  await screen.findByRole('option', { name: 'Ann Broker' });
  fireEvent.change(screen.getByLabelText('Person'), { target: { value: 'p1' } });
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'DOCUMENTS' } });
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-31' } });
  // The whole last day, in the reader's own time zone.
  await waitFor(() => expect(company).toHaveBeenLastCalledWith({ person: 'p1', topic: 'DOCUMENTS', from: new Date(2026, 11, 1).toISOString(), until: new Date(2027, 0, 1).toISOString(), before: undefined }));
});

it('downloads every page, each from where the last one ended', async () => {
  show();
  await screen.findByRole('listitem');
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(company.mock.calls.map(([f]) => f).filter((f) => f.size)).toEqual([undefined, 50, 20].map((before) => expect.objectContaining({ before, size: 500 })));
});

it('never gives half of too much, or a file that stopped halfway', async () => {
  const said = vi.spyOn(toast, 'error').mockReturnValue('' as never);
  show();
  await screen.findByRole('listitem');
  company.mockResolvedValueOnce(answer([line('x')], 9, 10_001));
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(said).toHaveBeenLastCalledWith(expect.stringContaining('more than 10,000 actions')));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
  company.mockResolvedValueOnce(answer([line('x')], 9, 1001)).mockRejectedValueOnce(new Error('no'));
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(said).toHaveBeenLastCalledWith(expect.stringContaining('could not be made')));
  expect(saved).toEqual([]);
});

it('somebody who sees only their own is told so and gets no person filter', async () => {
  show(false);
  expect(screen.getByText(/What you did, newest first/)).toBeVisible();
  expect(screen.queryByLabelText('Person')).toBeNull();
  expect(people).not.toHaveBeenCalled();
});
