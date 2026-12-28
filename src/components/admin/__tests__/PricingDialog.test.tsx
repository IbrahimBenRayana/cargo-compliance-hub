/** Invoiced terms are typed by a person: a blank is an error, never $250. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PricingDialog } from '../PricingDialog';
import { adminApi, type AdminOrganization } from '@/api/client';

vi.mock('@/api/client', () => ({ adminApi: { setPricing: vi.fn(async () => ({})) } }));

const org = {
  id: 'o1', name: 'Acme',
  pricing: { isfCents: 500, entryLinkedCents: null, entryOnlyCents: null, effective: { isfCents: 500, entryLinkedCents: null, entryOnlyCents: null } },
  billing: { mode: 'invoiced', monthlyMinimumCents: 25000, includedIsfs: 50, isfBands: [], billingStartsOn: null, billingHold: false, bankAccount: null },
} as unknown as AdminOrganization;
const open = () => render(<QueryClientProvider client={new QueryClient()}><PricingDialog org={org} onClose={vi.fn()} /></QueryClientProvider>);
const save = () => screen.getByRole('button', { name: 'Save' });

beforeEach(() => vi.clearAllMocks());

describe('PricingDialog invoiced terms', () => {
  it.each([['Monthly minimum ($)', /monthly minimum/i], ['ISFs included', /included each month/i]])('asks for a blank "%s"', (label, message) => {
    open();
    fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(save()).toBeDisabled();
  });

  it('saves a typed 0 as no minimum', async () => {
    open();
    fireEvent.change(screen.getByLabelText('Monthly minimum ($)'), { target: { value: '0' } });
    fireEvent.click(save());
    await waitFor(() => expect(adminApi.setPricing).toHaveBeenCalledWith('o1', expect.objectContaining({ monthlyMinimumCents: 0 })));
  });
});
