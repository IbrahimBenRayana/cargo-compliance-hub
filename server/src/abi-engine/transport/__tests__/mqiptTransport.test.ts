/**
 * MqiptTransport is an HTTP client to the mq-bridge sidecar (the Debian
 * container that owns the IBM MQ binding — see server/mq-bridge/). These
 * tests run against an in-process fake bridge; the real bridge is verified
 * live with CBP's TRADE.VERIFY round-trip.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BRIDGE_REFUSED, MqiptTransport } from '../mqiptTransport.js';
import { createTransport } from '../index.js';

interface RecordedRequest {
  method: string;
  url: string;
  token: string | undefined;
  body: unknown;
}

let server: http.Server;
let baseUrl: string;
let requests: RecordedRequest[];
let respond: (req: RecordedRequest) => { status: number; body: unknown };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        token: req.headers['x-bridge-token'] as string | undefined,
        body: raw ? JSON.parse(raw) : undefined,
      };
      requests.push(recorded);
      const { status, body } = respond(recorded);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  requests = [];
  respond = () => ({ status: 200, body: {} });
});

describe('createTransport', () => {
  const nowhere = 'http://bridge.invalid';

  it('sends air through its own bridge when it has one, and ABI never', async () => {
    const cfg = { ABI_TRANSPORT: 'mqipt', MQIPT_BRIDGE_URL: nowhere, MQIPT_AIR_BRIDGE_URL: baseUrl, MQIPT_BRIDGE_TOKEN: 's3cret' };
    respond = () => ({ status: 200, body: { messageId: 'air1' } });
    expect(await createTransport(cfg, 'air').send(['FSQ'])).toEqual({ messageId: 'air1' });
    expect(requests[0]).toMatchObject({ token: 's3cret', body: { channel: 'air', text: 'FSQ' } });
    await expect(createTransport(cfg).send(['A'])).rejects.toThrow('unreachable');
    expect(requests).toHaveLength(1);
  });

  it('sends air through the ABI bridge when it has none of its own', async () => {
    respond = () => ({ status: 200, body: { messageId: 'air2' } });
    const air = createTransport({ ABI_TRANSPORT: 'mqipt', MQIPT_BRIDGE_URL: baseUrl, MQIPT_AIR_BRIDGE_URL: '' }, 'air');
    expect(await air.send(['FSQ'])).toEqual({ messageId: 'air2' });
  });
});

describe('MqiptTransport (bridge client)', () => {
  it('refuses to construct without a bridge URL', () => {
    expect(() => new MqiptTransport({ bridgeUrl: '' })).toThrow(/MQIPT_BRIDGE_URL/);
  });

  it('sends a batch via POST /send with the auth token and returns the MQ message id', async () => {
    respond = () => ({ status: 200, body: { messageId: 'abc123' } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl, token: 'sekrit' });
    const receipt = await t.send(['A-LINE', 'Z-LINE'], { correlationId: 'corr-9' });
    expect(receipt.messageId).toBe('abc123');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/send',
      token: 'sekrit',
      body: { lines: ['A-LINE', 'Z-LINE'], correlationId: 'corr-9' },
    });
  });

  it('receives batches via POST /receive', async () => {
    respond = () => ({ status: 200, body: { batches: [['A1', 'Z1'], ['A2', 'Z2']] } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl });
    const batches = await t.receive({ timeoutMs: 5000, max: 2 });
    expect(batches).toEqual([['A1', 'Z1'], ['A2', 'Z2']]);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/receive',
      body: { timeoutMs: 5000, max: 2 },
    });
  });

  it('passes the bridge healthcheck through verbatim', async () => {
    respond = () => ({ status: 200, body: { ok: true, detail: 'connected to QGC1' } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl });
    await expect(t.healthcheck()).resolves.toEqual({ ok: true, detail: 'connected to QGC1' });
  });

  it('surfaces bridge-level MQ failures as errors on send', async () => {
    respond = () => ({ status: 502, body: { error: 'MQRC 2538 (host not available)' } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl });
    await expect(t.send(['A-LINE'])).rejects.toThrow(/MQRC 2538/);
  });

  it('reports an unreachable bridge as an unhealthy check, not a crash', async () => {
    const t = new MqiptTransport({ bridgeUrl: 'http://127.0.0.1:1' });
    const health = await t.healthcheck();
    expect(health.ok).toBe(false);
    expect(health.detail).toMatch(/bridge/i);
  });

  it('runs the CBP TRADE.VERIFY round-trip via POST /verify', async () => {
    respond = () => ({ status: 200, body: { ok: true, detail: 'round-trip verified', echoed: 'PROBE' } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl, token: 'sekrit' });
    await expect(t.verify()).resolves.toMatchObject({ ok: true, detail: 'round-trip verified' });
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/verify', token: 'sekrit' });
  });
});

describe('createTransport env wiring', () => {
  it('builds an MqiptTransport from MQIPT_BRIDGE_URL', () => {
    const t = createTransport({ ABI_TRANSPORT: 'mqipt', MQIPT_BRIDGE_URL: baseUrl });
    expect(t.kind).toBe('mqipt');
  });

  it('fails loudly when mqipt is selected but the bridge URL is missing', () => {
    expect(() => createTransport({ ABI_TRANSPORT: 'mqipt' })).toThrow(/MQIPT_BRIDGE_URL/);
  });

  it('still defaults to the mock transport', () => {
    expect(createTransport({}).kind).toBe('mock');
  });
});

describe('MqiptTransport failure classification', () => {
  it('reports a refused connection as unreachable (the request never reached the bridge)', async () => {
    // Grab a free port, then close it so nothing is listening there.
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    const closed = new MqiptTransport({ bridgeUrl: `http://127.0.0.1:${port}` });
    await expect(closed.send(['A'])).rejects.toThrow(/^mq-bridge unreachable/);
  });
});

describe('MqiptTransport air channel (docs/specs/air-ams-native.md)', () => {
  it('sends the air message as raw CRLF text on the air channel', async () => {
    respond = () => ({ status: 200, body: { messageId: 'abc' } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl, channel: 'air' });
    const wire = '\r\n\x01WASUSCR\r\n.ABCDEFG \r\n\x02FSQ\r\n999-12345675-H1\r\nFSQ/02\r\n\x03';
    await t.send(wire.split('\r\n'), { correlationId: 'MCLX' });
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/send', body: { channel: 'air', text: wire, correlationId: 'MCLX' } });
  });

  it('browses, acks and checks health on the air pair', async () => {
    respond = (r) => (r.url === '/browse' ? { status: 200, body: { messages: [] } } : { status: 200, body: { acked: [], missing: [], ok: true } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl, channel: 'air' });
    await t.browse({ max: 5 });
    await t.ack(['a'.repeat(48)]);
    await t.healthcheck();
    expect(requests.map((r) => r.url)).toEqual(['/browse', '/ack', '/health?channel=air']);
    expect(requests[0].body).toMatchObject({ channel: 'air', max: 5 });
    expect(requests[1].body).toMatchObject({ channel: 'air' });
  });

  it('leaves ABI requests exactly as before (no channel field)', async () => {
    respond = () => ({ status: 200, body: { messageId: 'abc', messages: [] } });
    const t = createTransport({ ABI_TRANSPORT: 'mqipt', MQIPT_BRIDGE_URL: baseUrl });
    await t.send(['A'], {});
    await t.browse();
    expect(requests[0].body).toEqual({ lines: ['A'] });
    expect(requests[1].body).not.toHaveProperty('channel');
  });

  it('reports a channel refusal as refused before sending, so it is provably not sent', async () => {
    respond = () => ({ status: 503, body: { error: 'air queues are not configured on this bridge', code: 'CHANNEL_NOT_CONFIGURED' } });
    const t = new MqiptTransport({ bridgeUrl: baseUrl, channel: 'air' });
    await expect(t.send(['FRI'], { correlationId: 'MCLX' })).rejects.toThrow(/^mq-bridge refused before sending: air queues/);
  });
});

describe('MqiptTransport DIS channel (docs/specs/dis.md)', () => {
  it('sends the XML untouched, and names the channel in the address so that the bridge takes a large one', async () => {
    respond = () => ({ status: 200, body: { messageId: 'dis1' } });
    const t = createTransport({ ABI_TRANSPORT: 'mqipt', MQIPT_BRIDGE_URL: baseUrl }, 'dis');
    expect(await t.send(['<DIS:a>x</DIS:a>'], { correlationId: 'MCLX' })).toEqual({ messageId: 'dis1' });
    expect(requests[0]).toMatchObject({ url: '/send?channel=dis', body: { channel: 'dis', text: '<DIS:a>x</DIS:a>', correlationId: 'MCLX' } });
  });

  it('knows that nothing left when the bridge or the queue refuses it', async () => {
    const t = new MqiptTransport({ bridgeUrl: baseUrl, channel: 'dis' });
    respond = () => ({ status: 503, body: { error: 'no DIS queues', code: 'CHANNEL_NOT_CONFIGURED' } });
    await expect(t.send(['<a/>'])).rejects.toThrow(`${BRIDGE_REFUSED}: no DIS queues`);
    respond = () => ({ status: 502, body: { error: 'too large', phase: 'put', reasonCode: 2010, completionCode: 2 } });
    await expect(t.send(['<a/>'])).rejects.toThrow(`${BRIDGE_REFUSED}: too large`);
  });
});

describe('a send the bridge reports as failed', () => {
  const failing = async (body: object, status = 502) => {
    respond = () => ({ status, body: { error: 'MQ said no', ...body } });
    return new MqiptTransport({ bridgeUrl: baseUrl }).send(['A']).then(() => 'sent', (err: Error) => err.message);
  };
  const NOT_SENT = `${BRIDGE_REFUSED}: MQ said no`;

  it.each(['request', 'connect', 'open'])('never left when it got no further than %s', async (phase) => {
    expect(await failing({ phase, reasonCode: 2009, completionCode: 2 })).toBe(NOT_SENT);
  });

  it.each([2010, 2030, 2031, 2051, 2053])('never left when the queue refused it (%i)', async (reasonCode) => {
    expect(await failing({ phase: 'put', reasonCode, completionCode: 2 })).toBe(NOT_SENT);
    expect(await failing({ phase: 'put', reasonCode, completionCode: 1 }), 'only a warning').toBe('MQ said no');
  });

  it.each([2009, 2549, 2102, undefined])('may have left when the put failed any other way (%s)', async (reasonCode) => {
    expect(await failing({ phase: 'put', reasonCode, completionCode: 2 })).toBe('MQ said no');
  });

  it('may have left when the bridge does not say how far it got', async () => {
    expect(await failing({ reasonCode: 2053, completionCode: 2 })).toBe('MQ said no');
    expect(await failing({}, 401)).toBe('MQ said no');
  });
});

it('browse marks a message MQ could not read, next to the ones it could', async () => {
  respond = () => ({ status: 200, body: { messages: [{ msgId: 'a', lines: ['A'], raw: 'QQ==' }], unreadable: [{ msgId: 'b', raw: 'wQ==', reasonCode: 2119, ccsid: 37 }] } });
  expect(await new MqiptTransport({ bridgeUrl: baseUrl }).browse()).toEqual({ emptied: false, messages: [
    { msgId: 'a', lines: ['A'], raw: 'QQ==' },
    { msgId: 'b', lines: [], raw: 'wQ==', unreadable: { reasonCode: 2119, ccsid: 37 } },
  ] });
});
