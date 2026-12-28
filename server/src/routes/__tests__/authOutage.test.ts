/** The database being away says nothing about someone's session: nobody is signed out for it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';

const { prisma } = vi.hoisted(() => ({ prisma: { user: { findUnique: vi.fn(), update: vi.fn() } } }));
vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import authRoutes from '../auth.js';
import { env } from '../../config/env.js';

async function ask(path: string, init: RequestInit): Promise<Response> {
  const app = express().use(cookieParser()).use('/auth', authRoutes);
  const server = app.listen(0);
  try {
    return await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/auth${path}`, init);
  } finally { server.close(); }
}
const refresh = (secret = env.JWT_REFRESH_SECRET) => ask('/refresh', { method: 'POST', headers: { cookie: `mcl_refresh=${jwt.sign({ sub: 'u1', type: 'refresh' }, secret)}` } });

beforeEach(() => { vi.clearAllMocks(); prisma.user.findUnique.mockRejectedValue(new Error("Can't reach database server")); });

describe('while the database is away', () => {
  it('a refresh answers 503 and keeps the cookie', async () => {
    const res = await refresh();
    expect(res.status).toBe(503);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('a signed-in request answers 503', async () => {
    const res = await ask('/me', { headers: { authorization: `Bearer ${jwt.sign({ sub: 'u1' }, env.JWT_ACCESS_SECRET)}` } });
    expect(res.status).toBe(503);
  });

  it('a made-up cookie is still refused and cleared', async () => {
    const res = await refresh('another-secret-another-secret-another');
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toMatch(/mcl_refresh=;/);
  });
});
