/** A free account never sees the public price list; everyone else still does. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import UpgradePage from '../UpgradePage';

let billing: { data?: Record<string, unknown>; isLoading: boolean };
vi.mock('@/hooks/useBilling', () => ({
  useSubscription: () => billing,
  useSelectTier: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (s: (x: object) => unknown) => s({ user: { role: 'owner' } }) }));

const PRICE_TEXT = /\$|card|charge|billed|price|stripe/i;
const open = () => render(<MemoryRouter initialEntries={['/upgrade?plan=isf']}><UpgradePage /></MemoryRouter>);

describe('UpgradePage', () => {
  it('tells a free account that filing is free, with no price', () => {
    billing = { data: { noCharge: true, plan: { id: 'enterprise', name: 'Enterprise', isPublic: false } }, isLoading: false };
    const { container } = open();
    expect(screen.getByText('Filing is free on your plan')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(PRICE_TEXT);
  });

  it('shows no price while the plan is loading', () => {
    billing = { data: undefined, isLoading: true };
    expect(open().container.textContent).not.toMatch(PRICE_TEXT);
  });

  it('shows the price list to everyone else', () => {
    billing = { data: { noCharge: false, plan: null }, isLoading: false };
    open();
    expect(screen.getByText('$45')).toBeInTheDocument();
  });
});
