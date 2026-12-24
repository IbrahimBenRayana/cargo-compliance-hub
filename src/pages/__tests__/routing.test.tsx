/** Addresses people type or bookmark: /dashboard, and pages that do not exist. */
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Outlet } from 'react-router-dom';
import App from '@/App';

vi.mock('@/components/ProtectedRoute', () => ({ ProtectedRoute: () => <Outlet /> }));
vi.mock('@/components/AppLayout', () => ({ AppLayout: () => <div data-testid="shell"><Outlet /></div> }));
vi.mock('../Dashboard', () => ({ default: () => <h1>Today</h1> }));

const open = (path: string) => { window.history.pushState({}, '', path); render(<App />); };

it('opens the dashboard at /dashboard', async () => {
  open('/dashboard');
  expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
  expect(window.location.pathname).toBe('/');
});

it('keeps the app around a page that does not exist', async () => {
  open('/no-such-page');
  expect(await screen.findByRole('heading', { name: 'We could not find that page' })).toBeInTheDocument();
  expect(screen.getByTestId('shell')).toContainElement(screen.getByRole('link', { name: 'Go to the dashboard' }));
});
