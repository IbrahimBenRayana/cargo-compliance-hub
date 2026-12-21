/**
 * The ISF wizard warns when the bill is already on another ISF in the account,
 * so one shipment does not end up as two filings with two sets of reminders.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SameBillNotice } from '../wizard/SameBillNotice';

const sameBill = vi.fn();
vi.mock('@/api/client', () => ({ filingsApi: { sameBill: (p: unknown) => sameBill(p) } }));

function show(props: { masterBol: string; houseBol: string; excludeId?: string }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><SameBillNotice {...props} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => sameBill.mockReset());

describe('SameBillNotice', () => {
  it('names the bill and links the existing ISF in a new tab', async () => {
    sameBill.mockResolvedValue({ data: [{ id: 'f9', status: 'draft', masterBol: 'MAEU1', houseBol: 'HCLA12345678', createdAt: '2026-11-25T16:44:21Z' }] });
    show({ masterBol: 'MAEU1', houseBol: 'HCLA12345678', excludeId: 'f1' });

    expect(await screen.findByText(/Another ISF already uses bill HCLA12345678/, {}, { timeout: 2000 })).toBeTruthy();
    const link = screen.getByRole('link', { name: /draft ISF from/ });
    expect(link.getAttribute('href')).toBe('/shipments/f9');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(sameBill).toHaveBeenCalledWith({ masterBol: 'MAEU1', houseBol: 'HCLA12345678', excludeId: 'f1' });
  });

  it('stays quiet when the bill is new', async () => {
    sameBill.mockResolvedValue({ data: [] });
    const { container } = show({ masterBol: 'MAEU1', houseBol: 'HNEW1' });
    await new Promise((r) => setTimeout(r, 600));
    expect(sameBill).toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it('does not ask until a bill number is typed', async () => {
    show({ masterBol: 'MA', houseBol: '' });
    await new Promise((r) => setTimeout(r, 600));
    expect(sameBill).not.toHaveBeenCalled();
  });
});
