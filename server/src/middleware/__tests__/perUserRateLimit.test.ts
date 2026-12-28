/** People in one office share an internet address: signed in, each has their own limits. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import cookieParser from 'cookie-parser';
import express, { type RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { env } from '../../config/env.js';
import { aiReviewLimiter, authLimiter, ccApiLimiter, chatCreateLimiter, chatLimiter, classifyLimiter, filingMutationLimiter, generalLimiter } from '../rateLimiter.js';

const token = (sub: string, over: object = {}, secret = env.JWT_ACCESS_SECRET) => jwt.sign({ sub, orgId: 'o', role: 'admin', ...over }, secret, { expiresIn: '5m' });
let server: Server;
let base = '';

beforeAll(async () => {
  const app = express();
  const ok: RequestHandler = (_req, res) => { res.json({ ok: true }); };
  app.use(cookieParser());
  app.get(['/api/v1/any', '/api/v1/auth/refresh'], generalLimiter, ok);
  app.get('/api/v1/login', authLimiter, ok);
  for (const [name, limiter] of Object.entries({ ccApiLimiter, filingMutationLimiter, chatLimiter, classifyLimiter, aiReviewLimiter, chatCreateLimiter })) app.get(`/${name}`, limiter, ok);
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

/** How many of `times` requests were refused. */
async function refused(path: string, times: number, bearer?: string): Promise<number> {
  let count = 0;
  for (let i = 0; i < times; i++) if ((await fetch(base + path, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} })).status === 429) count++;
  return count;
}

describe('limits for signed-in people', () => {
  it('gives each person at one address their own 100 requests a minute', async () => {
    expect(await refused('/api/v1/any', 101, token('ana'))).toBe(1);
    expect(await refused('/api/v1/any', 100, token('ben'))).toBe(0);
  });

  it('counts a person once, whichever of their tokens is used', async () => {
    expect(await refused('/api/v1/any', 60, token('cho'))).toBe(0);
    expect(await refused('/api/v1/any', 41, token('cho', { role: 'viewer' }))).toBe(1);
  });

  it.each([['ccApiLimiter', 20], ['filingMutationLimiter', 30], ['chatLimiter', 20], ['classifyLimiter', 20], ['aiReviewLimiter', 10], ['chatCreateLimiter', 30]])('%s allows %i per person', async (name, max) => {
    expect(await refused(`/${name}`, max + 1, token('dee'))).toBe(1);
    expect(await refused(`/${name}`, 1, token('eli'))).toBe(0);
  });
});

describe('keeping a session going', () => {
  const cookie = (sub: string, secret = env.JWT_REFRESH_SECRET, type = 'refresh') => `mcl_refresh=${jwt.sign({ sub, type }, secret, { expiresIn: '5m' })}`;
  const go = async (value: string) => (await fetch(`${base}/api/v1/auth/refresh`, { headers: { cookie: value } })).status;

  it('counts per person too, by the refresh cookie', async () => {
    for (let i = 0; i < 100; i++) await go(cookie('fay'));
    expect(await go(cookie('fay'))).toBe(429);
    expect(await go(cookie('gus'))).toBe(200);
  });
});

describe('limits per address', () => {
  it('cannot be escaped by writing the address of a page in capitals', async () => {
    expect(await refused('/API/v1/any', 101, token('hal'))).toBe(1);
  });


  // One budget for all of them, or inventing tokens would lift the limit.
  it('count everyone who is not signed in together, and any token that is not a valid session', async () => {
    const notSessions = [undefined, 'nonsense', token('x', {}, 'another-secret-another-secret-another'), token('y', { typ: 'mfa' }), jwt.sign({ orgId: 'o' }, env.JWT_ACCESS_SECRET), jwt.sign({ sub: 'z', orgId: 'o' }, env.JWT_ACCESS_SECRET, { expiresIn: -10 })];
    let count = 0;
    for (let i = 0; i < 120; i++) count += await refused('/api/v1/any', 1, notSessions[i % notSessions.length]);
    expect(count).toBe(20);
    for (const secret of ['another-secret-another-secret-another', env.JWT_ACCESS_SECRET]) expect((await fetch(`${base}/api/v1/any`, { headers: { cookie: `mcl_refresh=${jwt.sign({ sub: 'ivy', type: 'refresh' }, secret)}` } })).status).toBe(429);
    expect((await fetch(`${base}/api/v1/any`, { headers: { cookie: `mcl_refresh=${jwt.sign({ sub: 'ivy', type: 'other' }, env.JWT_REFRESH_SECRET)}` } })).status).toBe(429);
  });

  it('stay on signing in, also with a valid token', async () => {
    let count = 0;
    for (let i = 0; i < 12; i++) count += await refused('/api/v1/login', 1, token(`person-${i}`));
    expect(count).toBe(2);
  });
});
