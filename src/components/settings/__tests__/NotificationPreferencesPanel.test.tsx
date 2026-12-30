import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

let releaseFirst = false;
const { preferences } = vi.hoisted(() => ({ preferences: { data: [] } })); // the same one on every render
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { features: { releaseFirst } } }) }));
vi.mock('@/hooks/useFilings', () => ({
  useNotificationPreferences: () => ({ data: preferences, isLoading: false }),
  useUpdateNotificationPreferences: () => ({ mutate: vi.fn(), isPending: false }),
}));
import { NotificationPreferencesPanel } from '../NotificationPreferencesPanel';

it.each([[true, 1], [false, 0]])('offers the summary reminder only to those who can send a release first: %s', (on, shown) => {
  releaseFirst = on;
  render(<NotificationPreferencesPanel />);
  expect(screen.queryAllByRole('checkbox', { name: 'Entry summary due, email' })).toHaveLength(shown);
  expect(screen.getByRole('checkbox', { name: 'CBP status notices, email' })).toBeInTheDocument();
});
