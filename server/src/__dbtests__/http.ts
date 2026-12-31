/** Calls a router over HTTP as a signed-in user, with the real middleware. */
import type { AddressInfo } from 'node:net';
import express, { type Router } from 'express';
import 'express-async-errors';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export async function serve(routers: Record<string, Router>) {
  const app = express();
  app.use(express.json());
  for (const [path, router] of Object.entries(routers)) app.use(path, router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    call: async (userId: string, method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
      const res = await fetch(base + path, {
        method,
        // A form sets its own content type.
        headers: { authorization: `Bearer ${jwt.sign({ sub: userId }, env.JWT_ACCESS_SECRET)}`, ...(!(body instanceof FormData) && { 'content-type': 'application/json' }), ...headers },
        ...(body !== undefined && { body: body instanceof FormData ? body : JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, headers: res.headers, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
    },
    stop: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}
