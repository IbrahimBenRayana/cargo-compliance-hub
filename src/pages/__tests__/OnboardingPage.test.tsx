/** First run for a new organization: what is saved, when we leave, and what a free plan never sees. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import OnboardingPage from '../OnboardingPage';
import { useAuthStore } from '@/hooks/useAuth';
import { settingsApi, organizationApi } from '@/api/client';

let billing: { data?: Record<string, unknown>; isLoading: boolean };
vi.mock('@/hooks/useBilling', () => ({
  useSubscription: () => billing,
  useSelectTier: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/components/billing/CardCapture', () => ({ CardCapture: () => <div>CARD FORM</div> }));
vi.mock('@/api/client', async (original) => ({
  ...(await original<object>()),
  settingsApi: { updateOrganization: vi.fn() },
  organizationApi: { completeOnboarding: vi.fn() },
}));

const PAID = { plan: { id: 'isf', name: 'ISF Filing' }, pricing: { isfCents: 4500, entryLinkedCents: null, entryOnlyCents: null }, canFile: false, noCharge: false };
const FREE = { plan: { id: 'enterprise', name: 'Enterprise' }, pricing: { isfCents: 0, entryLinkedCents: 0, entryOnlyCents: 0 }, canFile: true, noCharge: true };

function open(role = 'owner') {
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false,
    user: { id: 'u1', role, organization: { id: 'o1', name: 'Acme', onboardingCompleted: false } } as never,
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/onboarding']}>
        <Routes>
          <Route path="/onboarding" element={<OnboardingPage />} />
          <Route path="/" element={<div>DASHBOARD</div>} />
          <Route path="/shipments/new" element={<div>NEW ISF</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveCompany = () => fireEvent.click(screen.getByRole('button', { name: /Save & Continue/ }));

beforeEach(() => {
  vi.clearAllMocks();
  billing = { data: FREE, isLoading: false };
  vi.mocked(settingsApi.updateOrganization).mockResolvedValue({} as never);
  vi.mocked(organizationApi.completeOnboarding).mockResolvedValue({} as never);
});

describe('OnboardingPage', () => {
  it('saves the phone and website with the company profile', async () => {
    open();
    type(/^Phone/, ' +1 (555) 010-0199 ');
    type(/^Website/, 'https://example.com');
    saveCompany();
    await waitFor(() => expect(settingsApi.updateOrganization).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Acme', phone: '+1 (555) 010-0199', website: 'https://example.com' }),
    ));
  });

  it('leaves out what was not typed, so nothing saved is cleared', async () => {
    open();
    saveCompany();
    await waitFor(() => expect(settingsApi.updateOrganization).toHaveBeenCalled());
    expect(vi.mocked(settingsApi.updateOrganization).mock.calls[0][0]).toMatchObject({ phone: undefined, website: undefined });
  });

  it('does not accept a phone number too short to file an entry with', () => {
    open();
    type(/^Phone/, '555-0199');
    expect(screen.getByText(/10-digit phone number/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save & Continue/ })).toBeDisabled();
  });

  it('shows a free plan no card, charge or price, and no payment step', async () => {
    const { container } = open();
    const forbidden = /card|charge|payment|price|\$|billed/i;
    expect(container.textContent).not.toMatch(forbidden);
    saveCompany();
    expect(await screen.findByText(/almost ready/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(forbidden);
  });

  it('keeps the payment step for a paying plan', async () => {
    billing = { data: PAID, isLoading: false };
    open();
    saveCompany();
    expect(await screen.findByText('Add a payment method')).toBeInTheDocument();
  });

  it('waits for the plan before going on, rather than guessing', () => {
    billing = { data: undefined, isLoading: true };
    const { container } = open();
    expect(container.textContent).not.toMatch(/payment/i);
    expect(screen.getByRole('button', { name: /Save & Continue/ })).toBeDisabled();
  });

  it.each([[/Create your first ISF/, 'NEW ISF'], [/Explore the dashboard/, 'DASHBOARD']])('%s leaves only once onboarding is saved', async (button, destination) => {
    let finish!: (v: never) => void;
    vi.mocked(organizationApi.completeOnboarding).mockReturnValue(new Promise((r) => { finish = r; }));
    open();
    saveCompany();
    fireEvent.click(await screen.findByRole('button', { name: button }));
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(screen.queryByText(destination)).not.toBeInTheDocument();
    await act(async () => finish({} as never));
    expect(await screen.findByText(destination)).toBeInTheDocument();
    expect(useAuthStore.getState().user?.organization.onboardingCompleted).toBe(true);
  });

  it('stays when the save fails', async () => {
    vi.mocked(organizationApi.completeOnboarding).mockRejectedValue(new Error('down'));
    open();
    saveCompany();
    fireEvent.click(await screen.findByRole('button', { name: /Create your first ISF/ }));
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(screen.queryByText('NEW ISF')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create your first ISF/ })).toBeEnabled();
  });

  it.each(['operator', 'viewer'])('sends a %s straight to the app: only owners and admins can set it up', async (role) => {
    open(role);
    expect(await screen.findByText('DASHBOARD')).toBeInTheDocument();
    expect(useAuthStore.getState().user?.organization.onboardingCompleted).toBe(true);
    expect(organizationApi.completeOnboarding).not.toHaveBeenCalled();
  });
});
