import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import { beforeEach, expect, it, vi } from 'vitest';
import { historyApi } from '@/api/client';
import type { CompanyHistory, HistoryLine } from '@/types/history';
import { ActivitySettings } from '../ActivitySettings';

const line = (id: string): HistoryLine => ({ id, at: '2026-12-30T10:00:00Z', by: 'Ann Broker', via: 'APP', apiKey: null, action: 'filing.updated', changes: [], more: 0, facts: {}, about: { kind: 'filing', id: 'f1', label: 'HOUSE1' } });
const answer = (data: HistoryLine[], total = data.length, pageSize = 30): CompanyHistory => ({ data, newest: 77, pagination: { page: 1, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } });
const company = vi.spyOn(historyApi, 'company');
const people = vi.spyOn(historyApi, 'people');
let saved: Blob[];
beforeEach(() => {
  company.mockReset().mockImplementation(async ({ size, page }) => (size ? answer([line(`d${page}`)], 1001, 500) : answer([line('a')], 61)));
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
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await waitFor(() => expect(company).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
  await screen.findByRole('option', { name: 'Ann Broker' });
  fireEvent.change(screen.getByLabelText('Person'), { target: { value: 'p1' } });
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'DOCUMENTS' } });
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-31' } });
  // The whole last day, in the reader's own time zone.
  await waitFor(() => expect(company).toHaveBeenLastCalledWith({ person: 'p1', topic: 'DOCUMENTS', from: new Date(2026, 11, 1).toISOString(), until: new Date(2027, 0, 1).toISOString(), page: 1 }));
});

it('downloads every page of what was there at the first one', async () => {
  show();
  await screen.findByRole('listitem');
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(company.mock.calls.map(([f]) => f).filter((f) => f.size)).toEqual([1, 2, 3].map((page) => expect.objectContaining({ page, size: 500, ...(page > 1 && { newest: 77 }) })));
});

it('never gives half of too much, or a file that stopped halfway', async () => {
  const said = vi.spyOn(toast, 'error').mockReturnValue('' as never);
  show();
  await screen.findByRole('listitem');
  company.mockResolvedValueOnce(answer([line('x')], 10_001, 500));
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
  await waitFor(() => expect(said).toHaveBeenLastCalledWith(expect.stringContaining('more than 10,000 actions')));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
  company.mockResolvedValueOnce(answer([line('x')], 1001, 500)).mockRejectedValueOnce(new Error('no'));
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
