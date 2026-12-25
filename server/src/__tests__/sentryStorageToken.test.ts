/** The off-site storage's token is in its addresses: Sentry must not keep them. */
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startFakeStorage } from '../__dbtests__/fakeStorage.js';
import { withoutStorageCalls } from '../instrument.js';

let storage: Awaited<ReturnType<typeof startFakeStorage>>;
beforeAll(async () => { storage = await startFakeStorage(); });
afterAll(async () => { await Sentry.close(); await storage.stop(); });

it('keeps the token out of traces and errors, and still records other calls', async () => {
  const token = ['TOP', 'SECRET'].join(''); // Sentry quotes this file, too
  const sent: string[] = [];
  Sentry.init({
    dsn: 'https://a@127.0.0.1/1', tracesSampleRate: 1, integrations: [withoutStorageCalls],
    transport: () => ({ send: async (e) => { sent.push(JSON.stringify(e)); return {}; }, flush: async () => true }),
  });
  await Sentry.startSpan({ name: 'request', op: 'http.server' }, async () => {
    await fetch(`${storage.config.url}/a?sv=1&sig=${token}`, { method: 'PUT', body: 'x' });
    await fetch(`${storage.config.url}/ordinary?x=1`, { method: 'PUT', body: 'x' });
  });
  Sentry.captureException(new Error('something else'));
  await Sentry.flush(1000);
  const all = sent.join('\n');
  expect(all).toContain('something else');
  expect(all).toContain('/ordinary');
  expect(all).not.toContain(token);
});
