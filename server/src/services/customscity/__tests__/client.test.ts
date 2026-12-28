import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomsCityClient } from '../client.js';

const client = new CustomsCityClient('http://customscity.test', 'token', { baseDelayMs: 0, maxDelayMs: 1 });
const answers = (...list: Array<number | Error | [number, string]>) => {
  const fetch = vi.fn(async () => {
    const next = list.length > 1 ? list.shift()! : list[0];
    if (next instanceof Error) throw next;
    const [status, wait] = Array.isArray(next) ? next : [next, null];
    return new Response('{}', { status, headers: wait ? { 'Retry-After': wait } : {} });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const timeout = () => Object.assign(new Error('timed out'), { name: 'TimeoutError' });
afterEach(() => { vi.unstubAllGlobals(); });

describe('a filing is posted once when the result is unknown', () => {
  const posts = {
    createDocument: () => client.createDocument({} as never), sendDocument: () => client.sendDocument({}),
    createABIDocument: () => client.createABIDocument({} as never), sendABIDocument: () => client.sendABIDocument({} as never),
  };
  it.each(Object.entries(posts))('%s', async (_name, post) => {
    const timedOut = answers(timeout());
    await expect(post()).rejects.toThrow('timed out');
    expect(timedOut).toHaveBeenCalledTimes(1);
    const failed = answers(504);
    await post();
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('but again when it certainly did not arrive', async () => {
    const busy = answers(429, 200);
    expect((await client.sendDocument({})).status).toBe(200);
    expect(busy).toHaveBeenCalledTimes(2);
    const down = answers(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 200);
    expect((await client.sendDocument({})).status).toBe(200);
    expect(down).toHaveBeenCalledTimes(2);
  });
});

it('a question is asked again', async () => {
  const fetch = answers(timeout(), 503, 200);
  expect((await client.getMessages()).status).toBe(200);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('never waits longer than its own limit, whatever the server asks', async () => {
  answers([429, '3600'], [429, 'Wed, 21 Oct 2026 07:28:00 GMT'], 200);
  expect((await client.sendDocument({})).status).toBe(200);
});
