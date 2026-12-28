/** ProtectedRoute with the real session code: only the network is made up. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn();
beforeEach(() => { vi.resetModules(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

async function open() {
  const { ProtectedRoute } = await import('../ProtectedRoute');
  const seen: string[] = [];
  const look = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
  look.observe(document.body, { childList: true, subtree: true, characterData: true });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/shipments']}>
        <Routes><Route path="/login" element={<p>LOGIN</p>} /><Route element={<ProtectedRoute />}><Route path="/shipments" element={<p>SHIPMENTS</p>} /></Route></Routes>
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
