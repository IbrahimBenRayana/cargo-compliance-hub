'use strict';
/** The bridge over a stand-in for IBM's MQ library: what it answers when something fails. Run with: node --test */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBridge } = require('./app.js');
const { resolveChannels } = require('./channels.js');

const MQC = new Proxy(
  { MQCC_WARNING: 1, MQCC_FAILED: 2, MQRC_NO_MSG_AVAILABLE: 2033, MQRC_TRUNCATED_MSG_FAILED: 2080, MQGMO_BROWSE_FIRST: 16, MQGMO_BROWSE_NEXT: 32, MQGMO_ACCEPT_TRUNCATED_MSG: 64 },
  { get: (known, name) => known[name] ?? 0 },
);
// Sealed, like the errors of ibmmq 2.1.9 (lib/mqitypes.js): nothing can be added to them.
const mqError = (mqrc, mqcc = 2) => Object.seal(Object.assign(new Error(`failed with ${mqrc}`), { mqrc, mqcc }));

/** `fail` says which call fails and how; `queue` is what waits on the receive queue. */
function fakeMq({ fail = {}, queue = [], hangOpens = 0 } = {}) {
  const spin = (ms) => { for (const end = Date.now() + ms; Date.now() < end;); }; // GetSync blocks
  const calls = { connect: 0, open: 0, put: 0, disconnect: 0 };
  const failing = (name) => {
    calls[name]++;
    const err = typeof fail[name] === 'function' ? fail[name](calls[name]) : fail[name];
    if (err) throw err;
  };
  let cursor = 0;
  class Struct {}
  return {
    calls, MQC, MQCNO: Struct, MQSCO: Struct, MQOD: Struct, MQMD: Struct, MQPMO: Struct, MQGMO: Struct,
    ConnxPromise: async () => { failing('connect'); return {}; },
    OpenPromise: async () => { failing('open'); if (calls.open <= hangOpens) await new Promise(() => {}); return {}; },
    DiscPromise: async () => { calls.disconnect++; },
    PutPromise: async (_h, md, _pmo, buf) => { if (buf.includes('SLOW')) await new Promise((r) => setTimeout(r, 300)); failing('put'); md.MsgId = Buffer.alloc(24, 7); },
    GetSync: (_h, md, gmo, buf, cb) => {
      cursor = gmo.Options & MQC.MQGMO_BROWSE_FIRST ? 0 : cursor;
      const m = queue[cursor];
      if (!m) return cb(mqError(2033), 0);
      if (m.delay) spin(m.delay);
      md.MsgId = Buffer.alloc(24, m.id ?? cursor + 1);
      if (m.size > buf.length) {
        // As IBM documents 2079 and 2080: only an accepted truncation moves on to the next message.
        const accepted = gmo.Options & MQC.MQGMO_ACCEPT_TRUNCATED_MSG;
        if (accepted) cursor++;
        return cb(mqError(accepted ? 2079 : 2080, 1), m.size);
      }
      cursor++;
      md.CodedCharSetId = m.ccsid ?? 1208;
      m.bytes.copy(buf);
      cb(m.warning ? mqError(m.warning, 1) : null, m.bytes.length);
    },
  };
}

async function withBridge(options, run) {
  const mq = fakeMq(options);
  const channels = resolveChannels(options.queues ?? { MQ_SEND_QUEUE: 'IN', MQ_RECEIVE_QUEUE: 'OUT' });
  const { server } = createBridge({ mq, channels, log: () => {}, config: { browseBudgetMs: options.browseBudgetMs, browseTurnMs: options.browseTurnMs, token: 'secret', qmgr: 'QGC1', environment: 'CERT', recordDelimiter: 'lf' } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const post = async (path, body, token = 'secret') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', headers: { 'x-bridge-token': token }, body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  try {
    await run({ post, mq });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
const SEND = { lines: ['A', 'Z'] };

test('a send that works answers with the message id', () => withBridge({}, async ({ post }) => {
  assert.deepEqual(await post('/send', SEND), { status: 200, messageId: '07'.repeat(24) });
}));

for (const [phase, mqrc] of [['connect', 2538], ['open', 2085], ['put', 2009]]) {
  test(`a send that fails to ${phase} says so, with MQ's reason`, () => withBridge({ fail: { [phase]: mqError(mqrc) } }, async ({ post, mq }) => {
    const answer = await post('/send', SEND);
    assert.equal(answer.status, 502);
    assert.equal(answer.phase, phase);
    assert.equal(answer.reasonCode, mqrc);
    assert.equal(answer.completionCode, 2);
    assert.match(answer.error, new RegExp(`MQRC ${mqrc} \\(failed with ${mqrc}\\)`));
    if (phase !== 'put') assert.equal(mq.calls.put, 0);
  }));
}

test('a put that failed is never tried again, and the next send reconnects', () => withBridge({ fail: { put: (n) => (n === 1 ? mqError(2009) : null) } }, async ({ post, mq }) => {
  await post('/send', SEND);
  assert.equal(mq.calls.put, 1);
  assert.equal((await post('/send', SEND)).status, 200);
  assert.equal(mq.calls.connect, 2);
}));

test('a request the bridge refuses never got as far as MQ', () => withBridge({}, async ({ post, mq }) => {
  for (const answer of [await post('/send', { lines: [] }), await post('/send', 'not json'), await post('/send', SEND, 'wrong'), await post('/nowhere', {})]) {
    assert.equal(answer.phase, 'request');
    assert.notEqual(answer.status, 200);
  }
  assert.equal(mq.calls.connect, 0);
}));

test('browse returns the exact bytes next to the text', () => {
  const bytes = Buffer.from([0x41, 0xe9, 0x5a]); // not valid UTF-8
  return withBridge({ queue: [{ bytes }] }, async ({ post }) => {
    const { messages } = await post('/browse', {});
    assert.equal(messages.length, 1);
    assert.equal(messages[0].raw, bytes.toString('base64'));
  });
});

test('a message MQ could not convert does not hold back the ones behind it', () => {
  const bytes = Buffer.from([0xc1, 0xe9]);
  return withBridge({ queue: [{ bytes, warning: 2119, ccsid: 37 }, { bytes: Buffer.from('A\nZ') }] }, async ({ post }) => {
    const { messages, unreadable } = await post('/browse', {});
    assert.deepEqual(messages.map((m) => m.lines), [['A', 'Z']]);
    assert.deepEqual(unreadable, [{ msgId: '01'.repeat(24), raw: bytes.toString('base64'), reasonCode: 2119, ccsid: 37 }]);
  });
});

test('a queue that cannot be read is still an error', () => withBridge({ fail: { open: mqError(2035) } }, async ({ post }) => {
  const answer = await post('/browse', {});
  assert.equal(answer.status, 502);
  assert.equal(answer.reasonCode, 2035);
}));

const GOOD = { bytes: Buffer.from('A\nZ') };
const UNREADABLE = { bytes: Buffer.from([0xc1]), warning: 2119, ccsid: 37 };

test('a message too big to read does not hold back the ones behind it', () => withBridge({ queue: [{ size: 5 * 1024 * 1024 }, GOOD] }, async ({ post }) => {
  const { messages, unreadable } = await post('/browse', {});
  assert.deepEqual(messages.map((m) => m.lines), [['A', 'Z']]);
  assert.deepEqual(unreadable.map((m) => [m.msgId, m.reasonCode]), [['01'.repeat(24), 2079]]);
}));

test('unreadable messages do not use up the places of readable ones', () => withBridge({ queue: [...Array(30).fill(UNREADABLE), GOOD, GOOD, GOOD] }, async ({ post }) => {
  const { messages, unreadable } = await post('/browse', { max: 2 });
  assert.equal(messages.length, 2);
  assert.equal(unreadable.length, 30);
}));

test('a pull that takes too long returns what it has, and lets other requests through meanwhile', () => {
  const slow = { ...GOOD, delay: 30 };
  return withBridge({ queue: Array(40).fill(slow), browseBudgetMs: 200 }, async ({ post }) => {
    const pull = post('/browse', { max: 40 });
    const sent = post('/send', SEND).then(() => 'sent');
    assert.equal(await Promise.race([pull, sent]), 'sent');
    const { messages, emptied } = await pull;
    assert.equal(emptied, false);
    assert.ok(messages.length > 0 && messages.length < 40, String(messages.length));
  });
});

test('the bytes of unreadable messages never make the answer too large', () => withBridge({ queue: [...Array(12).fill({ ...UNREADABLE, bytes: Buffer.alloc(1024 * 1024, 0xc1) }), GOOD] }, async ({ post }) => {
  const { messages, unreadable } = await post('/browse', {});
  assert.equal(messages.length, 1);
  assert.equal(unreadable.length, 12);
  assert.equal(unreadable.filter((m) => m.raw).length, 8);
}));

test('receive returns what it already took off the queue when a later message fails', () => withBridge({ queue: [GOOD, { size: 5 * 1024 * 1024 }] }, async ({ post }) => {
  assert.deepEqual((await post('/receive', { timeoutMs: 1 })).batches, [['A', 'Z']]);
}));

test('browse says whether it saw everything that was waiting', () => withBridge({ queue: [GOOD, UNREADABLE, GOOD] }, async ({ post }) => {
  assert.equal((await post('/browse', { max: 2 })).emptied, false);
  assert.equal((await post('/browse', { max: 3 })).emptied, true);
}));

test('two pulls at once each see every message', () => withBridge({ queue: Array(10).fill(GOOD) }, async ({ post }) => {
  const pulls = await Promise.all([post('/browse', {}), post('/browse', {}), post('/browse', {})]);
  assert.deepEqual(pulls.map((p) => p.messages.length), [10, 10, 10]);
}));

test('a pull that hangs does not stop later pulls for good', () => withBridge({ queue: [GOOD], browseTurnMs: 50, hangOpens: 1 }, async ({ post }) => {
  post('/browse', {}).catch(() => {}); // never answers
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await post('/browse', {})).messages.length, 1);
}));

test('two messages with the same id are both returned', () => withBridge({ queue: [{ ...GOOD, id: 9 }, { ...GOOD, id: 9 }, GOOD] }, async ({ post }) => {
  assert.equal((await post('/browse', {})).messages.length, 3);
}));

test('receive never passes off a message too big to read as an answer', () => withBridge({ queue: [{ size: 5 * 1024 * 1024 }] }, async ({ post }) => {
  const answer = await post('/receive', { timeoutMs: 1 });
  assert.equal(answer.status, 502);
  assert.equal(answer.reasonCode, 2080);
}));

test('the connectivity check names the reason CBP cannot be reached', () => withBridge({ fail: { connect: mqError(2538) } }, async ({ mq, post }) => {
  assert.equal(mq.calls.connect, 0);
  assert.match((await post('/verify', {})).detail, /MQRC 2538/);
}));

test('a bridge for air alone sends air and never touches MQ for an ABI call', () => withBridge({ queues: { MQ_AIR_SEND_QUEUE: 'AIR.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' } }, async ({ post, mq }) => {
  for (const [path, body] of [['/send', SEND], ['/receive', { timeoutMs: 0 }], ['/browse', {}]]) {
    const refusal = await post(path, body);
    assert.equal(refusal.status, 503);
    assert.equal(refusal.code, 'CHANNEL_NOT_CONFIGURED');
  }
  assert.equal(mq.calls.connect, 0);
  assert.equal((await post('/send', { channel: 'air', text: 'FSQ' })).status, 200);
}));

const WITH_DIS = { MQ_SEND_QUEUE: 'IN', MQ_RECEIVE_QUEUE: 'OUT', MQ_AIR_SEND_QUEUE: 'AIR.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT', MQ_DIS_SEND_QUEUE: 'DIS.IN', MQ_DIS_RECEIVE_QUEUE: 'DIS.OUT' };

test('a DIS message with a 10 MB file goes through', () => withBridge({ queues: WITH_DIS }, async ({ post, mq }) => {
  const text = `<a>${'x'.repeat(14 * 1024 * 1024)}</a>`;
  assert.equal((await post('/send?channel=dis', { channel: 'dis', text })).status, 200);
  assert.equal(mq.calls.put, 1);
}));

test('the larger limit is for DIS sends alone', () => withBridge({ queues: WITH_DIS }, async ({ post, mq }) => {
  const large = 'x'.repeat(9 * 1024 * 1024);
  const tried = (path, body) => post(path, body).catch(() => ({ status: 0 })); // the bridge hangs up on a body that is too large
  for (const [path, body] of [['/send', { channel: 'dis', text: large }], ['/send?channel=air', { channel: 'air', text: large }], ['/browse?channel=dis', { channel: 'dis', large }]]) {
    assert.notEqual((await tried(path, body)).status, 200);
  }
  // The address asks for room, the body for another queue.
  assert.equal((await post('/send?channel=dis', { lines: [large] })).status, 400);
  assert.equal((await post('/send?channel=dis', { channel: 'air', text: 'x' })).status, 400);
  assert.equal((await post('/send', { channel: 'air', text: 'x'.repeat(1024 * 1024 + 1) })).status, 400);
  assert.equal(mq.calls.put, 0);
}));

const ABI_AND_DIS = { MQ_SEND_QUEUE: 'IN', MQ_RECEIVE_QUEUE: 'OUT', MQ_DIS_SEND_QUEUE: 'DIN', MQ_DIS_RECEIVE_QUEUE: 'DOUT' };

test('a slow document holds up no filing, and its own answers wait for it', () => withBridge({ queues: ABI_AND_DIS }, async ({ post, mq }) => {
  const done = [];
  const as = (name, p) => p.then((r) => { assert.equal(r.status, 200); done.push(name); });
  const slow = as('document', post('/send?channel=dis', { channel: 'dis', text: 'SLOW' }));
  await new Promise((r) => setTimeout(r, 50));
  await Promise.all([slow, as('read', post('/browse', { channel: 'dis' })), as('filing', post('/send', SEND))]);
  assert.deepEqual(done, ['filing', 'document', 'read']);
  assert.equal(mq.calls.connect, 2);
}));

test('a refused document leaves the connection of the filings alone', () => withBridge({ queues: ABI_AND_DIS, fail: { put: (n) => (n === 2 ? mqError(2010) : null) } }, async ({ post, mq }) => {
  await post('/send', SEND);
  assert.equal((await post('/send?channel=dis', { channel: 'dis', text: 'x' })).reasonCode, 2010);
  await post('/send', SEND);
  assert.deepEqual([mq.calls.connect, mq.calls.disconnect], [2, 1]);
}));
