import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ABIDocumentsListPage from '../ABIDocumentsListPage';

const { api } = vi.hoisted(() => ({ api: { list: vi.fn(), facets: vi.fn() } }));
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), abiDocumentsApi: api }));
vi.mock('@/components/shipment-detail/usePortName', () => ({ usePortName: () => null }));

const show = (path: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}><ABIDocumentsListPage /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  api.list.mockReset().mockResolvedValue({ data: [{ id: 'e1', status: 'DRAFT', entryNumber: 'QA190000703', entryType: '01', createdAt: '2026-11-01T10:00:00Z' }], pagination: { total: 1, totalPages: 1 } });
  api.facets.mockReset().mockResolvedValue({ status: { DRAFT: 1 } });
});

describe('ABIDocumentsListPage', () => {
  it('shows the whole entry number with hyphens, never cut off', async () => {
    show('/abi-documents');
    const link = await screen.findByRole('link', { name: 'QA1-9000070-3' });
    expect(link.className).not.toMatch(/truncate/);
    expect(screen.getByRole('button', { name: 'Actions for QA1-9000070-3' })).toBeInTheDocument();
  });

  it('finds an entry by its number typed with hyphens', async () => {
    show('/abi-documents?entry=QA1-9000070-3');
    await waitFor(() => expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ entryNumber: 'QA190000703' })));
    expect(api.facets).toHaveBeenCalledWith(expect.objectContaining({ entryNumber: 'QA190000703' }));
  });
});
