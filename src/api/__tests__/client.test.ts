/**
 * apiFetch 401 handling.
 *
 * Regression for the staging "login loop": a wrong password on /auth/login
 * returned 401, apiFetch treated it as an expired session, ran a refresh
 * (which failed — there is no session yet) and hard-redirected to /login.
 * The page reloaded and the "Invalid email or password" error was never shown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function loadClient() {
  // Fresh module per test — accessToken / lastRefresh are module state.
  vi.resetModules();
  return import('../client');
}

describe('apiFetch 401 handling', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('surfaces the server error for a rejected login instead of treating it as session expiry', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { error: 'Invalid email or password' }));
    const { authApi } = await loadClient();

    const err = await authApi.login('demo@mycargolens.com', 'wrong').catch((e) => e);

    expect(err.status).toBe(401);
    expect(err.body).toEqual({ error: 'Invalid email or password' });
    expect(fetchMock).toHaveBeenCalledTimes(1); // no /auth/refresh attempt
  });

  it('surfaces mfa_token_invalid from /auth/mfa/verify so LoginPage can reset to the password step', async () => {
    fetchMock.mockResolvedValueOnce(
      json(401, { error: 'Your sign-in session expired. Please log in again.', code: 'mfa_token_invalid' }),
    );
    const { authApi } = await loadClient();

    const err = await authApi.mfaVerify('stale-token', 'totp', '123456').catch((e) => e);

    expect(err.status).toBe(401);
    expect(err.body.code).toBe('mfa_token_invalid');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still recovers an expired session on authenticated routes via refresh + retry', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { error: 'Token expired' })) // GET /auth/me
      .mockResolvedValueOnce(json(200, { accessToken: 'fresh' })) // POST /auth/refresh
      .mockResolvedValueOnce(json(200, { id: 'u1', email: 'demo@mycargolens.com' })); // retry
    const { authApi, getAccessToken } = await loadClient();

    const me = await authApi.me();

    expect(me).toEqual({ id: 'u1', email: 'demo@mycargolens.com' });
    expect(getAccessToken()).toBe('fresh');
    expect(fetchMock.mock.calls[1][0]).toContain('/api/v1/auth/refresh');
  });

  // Too many requests, or a server that is restarting, says nothing about the session.
  it.each([
    ['too many requests', () => Promise.resolve(json(429, { error: 'Too many requests. Please try again shortly.' })), 429],
    ['a server that is down', () => Promise.resolve(json(502, {})), 503],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch')), 503],
  ])('keeps the session when the refresh meets %s', async (_name, refresh, status) => {
    const before = window.location.href;
    fetchMock.mockResolvedValueOnce(json(401, { error: 'Token expired' })).mockImplementationOnce(refresh);
    const { authApi } = await loadClient();

    const err = await authApi.me().catch((e) => e);

    expect(err.status).toBe(status);
    expect(err.message).not.toBe('Session expired');
    expect(err.body.error).toBe(err.message); // forms show body.error
    expect(window.location.href).toBe(before);
  });

  it('stays signed out when signing out could not reach the server, until the next sign-in', async () => {
    fetchMock.mockImplementation(async (url: string) => json(url.includes('/auth/refresh') ? 429 : 401, {}));
    await (await loadClient()).authApi.logout().catch(() => {});

    // The cookie is still there and would open the account again.
    fetchMock.mockReset().mockImplementation(async (url: string) => url.includes('/auth/refresh') ? json(200, { accessToken: 'back in' }) : json(401, {}));
    const later = await loadClient();
    expect((await later.authApi.me().catch((e) => e)).status).toBe(401);
    expect(later.getAccessToken()).toBeNull();

    later.setAccessToken('signed in again');
    expect((await loadClient()).getAccessToken()).toBeNull();
    fetchMock.mockReset().mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(200, { accessToken: 'fresh' })).mockResolvedValueOnce(json(200, { id: 'u1' }));
    expect(await (await loadClient()).authApi.me()).toEqual({ id: 'u1' });
  });

  it('refreshes again right after a refresh that was refused for now', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(429, {}))
      .mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(200, { accessToken: 'fresh' })).mockResolvedValueOnce(json(200, { id: 'u1' }));
    const { authApi } = await loadClient();

    await authApi.me().catch(() => {});
    expect(await authApi.me()).toEqual({ id: 'u1' });
  });
});

describe('apiFetch and an empty answer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('takes a 204 as success: a deleted draft entry was reported as "Unexpected end of JSON input"', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    const { abiDocumentsApi } = await loadClient();
    await expect(abiDocumentsApi.remove('e1')).resolves.toBeUndefined();
  });
});
