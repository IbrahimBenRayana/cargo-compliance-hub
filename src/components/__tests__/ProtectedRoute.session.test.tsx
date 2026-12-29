/** ProtectedRoute with the real session code: only the network is made up. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn();
beforeEach(() => { vi.resetModules(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

async function open() {
  const { ProtectedRoute } = await import('../ProtectedRoute');
  const { useLogout } = await import('@/hooks/useAuth');
  const Shipments = () => { const logout = useLogout(); return <button onClick={() => logout.mutate()}>Sign out</button>; };
  const seen: string[] = [];
  const look = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
  look.observe(document.body, { childList: true, subtree: true, characterData: true });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/shipments']}>
        <Routes><Route path="/login" element={<p>LOGIN</p>} /><Route element={<ProtectedRoute />}><Route path="/shipments" element={<Shipments />} /></Route></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return seen;
}

describe('opening a page', () => {
  it('goes to sign-in when there is no session, without an error on the way', async () => {
    fetchMock.mockImplementation(async () => answer(401));
    const seen = await open();
    await waitFor(() => expect(screen.getByText('LOGIN')).toBeInTheDocument());
    expect(seen.join(' ')).not.toMatch(/could not load/i);
  });

  it('says there were too many requests when the refresh is refused for now', async () => {
    fetchMock.mockImplementation(async (url: string) => answer(url.includes('/refresh') ? 429 : 401));
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many requests/i);
    expect(screen.queryByText('LOGIN')).toBeNull();
  });
});

describe('signing out', () => {
  it.each([['works', 200], ['meets too many requests', 429], ['meets a server that is away', 503]])('goes to sign-in when it %s', async (_name, status) => {
    fetchMock.mockImplementation(async () => answer(200, { id: 'u1', emailVerified: true }));
    await open();
    const button = await screen.findByRole('button', { name: 'Sign out' });
    fetchMock.mockImplementation(async (url: string) => answer(url.includes('/logout') ? status : status === 200 ? 401 : status));
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByText('LOGIN')).toBeInTheDocument());
  });
});
