import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { NotificationBell } from '../NotificationBell';

vi.mock('@/hooks/useFilings', () => ({
  useNotifications: () => ({ data: { data: [], unreadCount: 3, criticalUnreadCount: 3 }, isLoading: false }),
  useMarkNotificationRead: () => ({ mutate: vi.fn() }),
  useMarkAllNotificationsRead: () => ({ mutate: vi.fn() }),
}));

it('sets the critical count in white on a red dark enough to read (6.47 to 1)', () => {
  render(<MemoryRouter><NotificationBell /></MemoryRouter>);
  expect(screen.getByText('3')).toHaveClass('bg-red-700', 'text-white');
});
