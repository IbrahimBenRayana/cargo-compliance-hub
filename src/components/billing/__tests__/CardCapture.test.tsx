/**
 * BUG-009: Stripe's test-mode developer assistant opened a dark "Developers"
 * panel over the card form. Stripe.js is loaded with the assistant turned off.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const loadStripe = vi.fn(() => Promise.resolve(null));
vi.mock('@stripe/stripe-js', () => ({ loadStripe: (...a: unknown[]) => loadStripe(...(a as [])) }));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PaymentElement: () => null,
  useElements: () => null,
  useStripe: () => null,
}));
vi.mock('@/api/client', () => ({ billingApi: { config: () => Promise.resolve({ publishableKey: 'pk_test_123' }) } }));
vi.mock('@/hooks/useBilling', () => ({
  useCreateSetupIntent: () => ({ mutateAsync: () => Promise.resolve({ clientSecret: 'seti_secret' }), isPending: false, isError: false }),
  useSaveCard: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { CardCapture } from '../CardCapture';

describe('CardCapture', () => {
  it('loads Stripe.js with the developer assistant turned off', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><CardCapture /></QueryClientProvider>);
    await waitFor(() => expect(loadStripe).toHaveBeenCalled());
    expect(loadStripe).toHaveBeenCalledWith('pk_test_123', { developerTools: { assistant: { enabled: false } } });
  });
});
