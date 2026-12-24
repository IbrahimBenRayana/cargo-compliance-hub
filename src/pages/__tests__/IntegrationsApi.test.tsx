/** API settings: only what the product and the public API really do, and no vendor behind it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import IntegrationsApi from '../IntegrationsApi';

const { user, api } = vi.hoisted(() => ({
  user: { role: 'owner', isPlatformAdmin: false },
  api: { testConnection: vi.fn(), getEmailStatus: vi.fn(), testEmail: vi.fn() },
}));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (pick: (s: unknown) => unknown) => pick({ user }) }));
vi.mock('@/api/client', () => ({ integrationsApi: api, apiKeysApi: { list: async () => ({ apiKeys: [] }) }, filingsApi: {} }));

const show = () => render(<QueryClientProvider client={new QueryClient()}><IntegrationsApi /></QueryClientProvider>);

beforeEach(() => { user.isPlatformAdmin = false; });

describe('for a customer', () => {
  it('has no connection test to fail', () => {
    show();
    expect(screen.queryByRole('button', { name: /^Test|connection/i })).not.toBeInTheDocument();
  });

  it('describes ISF-5 as the importer-side filing it is', () => {
    show();
    expect(screen.queryByText(/Carrier Security Filing/)).not.toBeInTheDocument();
    expect(screen.getByText(/FROB/)).toBeInTheDocument();
  });

  it('names no gateway version, provider or feature without a screen', () => {
    const { container } = show();
    expect(container).not.toHaveTextContent(/gateway|\bv2\b|Azure|MID lookup|poller|Unchecked/i);
  });

  it('gives this site’s own API address', () => {
    show();
    expect(screen.getByText(`${window.location.origin}/api/public/v1`)).toBeInTheDocument();
  });

  it('promises only what each key scope can do', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
    expect(await screen.findByText('Create and send entries')).toBeInTheDocument();
    expect(screen.getByText('Create and send ISFs')).toBeInTheDocument();
    expect(screen.queryByText(/amend entry/i)).not.toBeInTheDocument();
  });
});

it('tells staff whether the connection works, not where it goes', async () => {
  user.isPlatformAdmin = true;
  api.testConnection.mockResolvedValue({ connected: true, environment: 'test', baseUrl: 'https://vendor.example' });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
  expect(await screen.findByText('Connected')).toBeInTheDocument();
  expect(screen.queryByText(/vendor\.example/)).not.toBeInTheDocument();
});
