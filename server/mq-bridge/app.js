'use strict';
/** The bridge's HTTP API over an MQ session (mqSession.js); index.js configures and starts it. */
const http = require('http');
const { pickChannel, rawToLines } = require('./channels.js');
const { MqSession, sleep } = require('./mqSession.js');

/** Unreadable messages stay on the queue, so a pull looks past this many of them. */
const MAX_UNREADABLE = 200;
/** The server gives up on a pull after 30 seconds. */
const BROWSE_BUDGET_MS = 15000;
/** Longer than any pull that still works: 60 seconds waiting, then the budget above. */
const BROWSE_TURN_MS = 90000;
/** Bytes of unreadable messages sent along with one pull. */
const MAX_UNREADABLE_BYTES = 8 * 1024 * 1024;

/** Largest request. A DIS message has a file in it, so its sends may be larger. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_DIS_BODY_BYTES = 24 * 1024 * 1024;

const DELIMITERS = { lf: '\n', crlf: '\r\n', none: '' };

/** mq is the ibmmq module, or a stand-in for tests. */
function createBridge({ mq, config: CONFIG, channels: CHANNELS, log = console.error }) {
  /** The queue pair a request names; throws an HTTP-shaped refusal when it cannot be served. */
  function channelOf(requested) {
    const picked = pickChannel(CHANNELS, requested);
    if (picked.error) {
      const err = new Error(picked.error);
      err.httpStatus = picked.status;
      // Refused before any MQ call: the caller may treat it as provably not sent.
      err.code = picked.code;
      throw err;
    }
    return picked.channel;
  }

  const DELIMITER = DELIMITERS[CONFIG.recordDelimiter];
  const session = new MqSession(mq, CONFIG);
  /** DIS has a connection of its own: calls on one connection wait for each other, and a 14 MB send takes long enough to make a filing time out. */
  const disSession = new MqSession(mq, CONFIG);

  /** Run an MQ operation; on failure reset the session so the next call reconnects. */
  async function using(s, fn) {
    try {
      return await fn(s);
    } catch (err) {
      await s.reset();
      throw err;
    }
  }
  const withSession = (fn) => using(session, fn);
  /** A read blocks this whole process while a send on the same connection runs, so with DIS they take turns. */
  const withChannel = (ch, fn) => (ch.name === 'dis' ? oneAtATime('dis connection', () => using(disSession, fn)) : withSession(fn));

  /** Two pulls of one queue share its browse position, so they take turns. A pull that hangs holds up the next only for a while. */
  const turns = new Map();
  function oneAtATime(queue, run) {
    let timer;
    const tooLong = new Promise((resolve) => { timer = setTimeout(resolve, CONFIG.browseTurnMs ?? BROWSE_TURN_MS); });
    const previous = Promise.race([turns.get(queue), tooLong]).finally(() => clearTimeout(timer));
    const turn = previous.then(run);
    turns.set(queue, turn.catch(() => {}));
    return turn;
  }

  const describeMqError = (err) =>
    err && err.mqrc !== undefined ? `MQRC ${err.mqrc} (${err.message})` : String((err && err.message) || err);

  // ── batch ↔ message codec ────────────────────────────────────────────────
  const linesToMessage = (lines) => lines.join(DELIMITER);
  // Keep records byte-for-byte (trailing pad spaces are significant in
  // fixed-width CATAIR); only drop lines that are entirely blank. Mainframe
  // batches often arrive as a pure 80-byte stream with NO delimiters (the
  // B&B spec forbids control characters), so when a message has no newlines
  // we chunk it into fixed 80-char records instead.
  const messageToLines = (text) => {
    if (/\r|\n/.test(text)) {
      return text.split(/\r?\n/).filter((l) => l.trim() !== '');
    }
    const lines = [];
    for (let i = 0; i < text.length; i += 80) lines.push(text.slice(i, i + 80));
    return lines.filter((l) => l.trim() !== '');
  };

  /** An answer given before any MQ call: nothing was sent. */
  const refused = (status, error) => ({ status, body: { error, phase: 'request' } });
  const badRequest = (message) => Object.assign(new Error(message), { httpStatus: 400 });

  // ── HTTP layer ───────────────────────────────────────────────────────────
  const json = (res, status, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(payload);
  };

  const readBody = (req, limit) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(badRequest('request body too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (chunks.length === 0) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(badRequest('invalid JSON body'));
        }
      });
      req.on('error', reject);
    });

  const handlers = {
    'GET /health': async (_body, query) => {
      const ch = channelOf(query.get('channel'));
      try {
        await withChannel(ch, async (s) => {
          await s.open(ch.send, false);
          await s.open(ch.receive, true);
        });
        return {
          status: 200,
          body: { ok: true, detail: `connected to ${CONFIG.qmgr}`, qmgr: CONFIG.qmgr, environment: CONFIG.environment, channel: ch.name },
        };
      } catch (err) {
        return {
          status: 200,
          body: { ok: false, detail: describeMqError(err), qmgr: CONFIG.qmgr, environment: CONFIG.environment, channel: ch.name },
        };
      }
    },

    'POST /send': async (body) => {
      const ch = channelOf(body.channel);
      if (ch.raw) {
        // Air: the complete Type-B message. DIS: the complete XML. Sent byte for byte.
        if (typeof body.text !== 'string' || body.text.trim() === '' || body.text.length > ch.maxText) {
          return refused(400, `text must be the complete ${ch.name} message (non-empty string, up to ${ch.maxText} characters)`);
        }
        const messageId = await withChannel(ch, (s) => s.put(ch.send, body.text, body.correlationId));
        return { status: 200, body: { messageId } };
      }
      if (!Array.isArray(body.lines) || body.lines.length === 0 || !body.lines.every((l) => typeof l === 'string')) {
        return refused(400, 'lines must be a non-empty string array');
      }
      const messageId = await withSession((s) =>
        s.put(ch.send, linesToMessage(body.lines), body.correlationId)
      );
      return { status: 200, body: { messageId } };
    },

    'POST /receive': async (body) => {
      const { receive } = channelOf('abi');
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 15000, 0), 60000);
      const max = Math.min(Math.max(Number(body.max) || 10, 1), 100);
      const batches = await withSession(async (s) => {
        const out = [];
        // Wait (up to timeoutMs) for the first message, then drain without waiting.
        const first = await s.getWithTimeout(receive, timeoutMs);
        if (first !== null) {
          out.push(messageToLines(first));
          while (out.length < max) {
            // What was read is already off the queue: a later failure must not lose it.
            const next = await s.getOne(receive).catch((err) => { log('mq-bridge: receive stopped early:', err); return null; });
            if (next === null) break;
            out.push(messageToLines(next));
          }
        }
        return out;
      });
      return { status: 200, body: { batches } };
    },

    // At-least-once receive (native go-live D2): browse leaves messages on the
    // queue; the server stores them, then /ack removes exactly those MsgIds.
    // A crash between the two re-delivers instead of losing CBP's response.
    'POST /browse': async (body) => {
      const ch = channelOf(body.channel);
      const toMessage = (m) => (ch.raw
        ? { msgId: m.msgId, text: m.text, lines: rawToLines(m.text), raw: m.raw }
        : { msgId: m.msgId, lines: messageToLines(m.text), raw: m.raw });
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 0, 0), 60000);
      const max = Math.min(Math.max(Number(body.max) || 25, 1), 100);
      const found = await oneAtATime(ch.receive, () => withChannel(ch, async (s) => {
        const out = { readable: [], unreadable: [], emptied: true };
        const deadline = Date.now() + timeoutMs;
        let first = await s.browseOne(ch.receive, true);
        while (first === null && Date.now() < deadline) {
          await sleep(500);
          first = await s.browseOne(ch.receive, true);
        }
        const stopAt = Date.now() + (CONFIG.browseBudgetMs ?? BROWSE_BUDGET_MS);
        for (let m = first; m !== null; m = await s.browseOne(ch.receive, false)) {
          (m.reasonCode ? out.unreadable : out.readable).push(m);
          if (out.readable.length >= max || out.unreadable.length >= MAX_UNREADABLE || Date.now() >= stopAt) {
            out.emptied = false; // there may be more
            break;
          }
          await new Promise(setImmediate); // reading blocks: let a send through
        }
        return out;
      }));
      // Kept apart, so a caller that does not know about them never stores them as answers.
      let room = MAX_UNREADABLE_BYTES;
      const unreadable = found.unreadable.map(({ msgId, raw, reasonCode, ccsid }) => {
        const size = Buffer.byteLength(raw, 'base64');
        const fits = size <= room;
        if (fits) room -= size;
        return { msgId, reasonCode, ccsid, ...(fits && { raw }) };
      });
      return { status: 200, body: { messages: found.readable.map(toMessage), unreadable, emptied: found.emptied } };
    },

    'POST /ack': async (body) => {
      const ch = channelOf(body.channel);
      const ids = Array.isArray(body.msgIds) ? body.msgIds : [];
      if (ids.length === 0 || ids.length > 100 || !ids.every((id) => typeof id === 'string' && /^[0-9a-f]{48}$/.test(id))) {
        return refused(400, 'msgIds must be 1-100 hex MQ message ids (48 chars)');
      }
      const result = await withChannel(ch, async (s) => {
        const acked = [];
        const missing = [];
        for (const id of ids) ((await s.ackById(ch.receive, id)) ? acked : missing).push(id);
        return { acked, missing };
      });
      return { status: 200, body: result };
    },

    // CBP's own connectivity check: put to TRADE.VERIFY.QR, the queue manager
    // echoes onto TRADE.VERIFY.QL. Proves TLS, channel, and queue access.
    'POST /verify': async () => {
      try {
        const result = await withSession(async (s) => {
          const probe = `MYCARGOLENS CONNECTIVITY CHECK ${new Date().toISOString()}`;
          await s.put(CONFIG.verifyPutQueue, probe);
          const echoed = await s.getWithTimeout(CONFIG.verifyGetQueue, 20000);
          return { probe, echoed };
        });
        if (result.echoed === null) {
          return { status: 200, body: { ok: false, detail: 'put succeeded but nothing echoed on the verify queue within 20s' } };
        }
        return { status: 200, body: { ok: true, detail: 'round-trip verified', echoed: result.echoed } };
      } catch (err) {
        return { status: 200, body: { ok: false, detail: describeMqError(err) } };
      }
    },
  };

  const server = http.createServer(async (req, res) => {
    if (CONFIG.token && req.headers['x-bridge-token'] !== CONFIG.token) {
      return json(res, 401, refused(401, 'unauthorized').body);
    }
    const url = new URL(req.url, 'http://bridge.internal');
    const route = `${req.method} ${url.pathname}`;
    const handler = handlers[route];
    if (!handler) return json(res, 404, refused(404, `no route ${route}`).body);
    try {
      // Named in the address too, because the limit has to be known before the body is read.
      const large = route === 'POST /send' && url.searchParams.get('channel') === 'dis';
      const body = req.method === 'POST' ? await readBody(req, large ? MAX_DIS_BODY_BYTES : MAX_BODY_BYTES) : {};
      if (large && body.channel !== 'dis') throw badRequest('the channel in the address and in the body differ');
      const result = await handler(body, url.searchParams);
      json(res, result.status, result.body);
    } catch (err) {
      if (err && err.httpStatus) return json(res, err.httpStatus, { ...refused(err.httpStatus, err.message).body, ...(err.code ? { code: err.code } : {}) });
      log(`mq-bridge: ${route} failed:`, err);
      // phase says how far it got; the caller decides from it whether a send may have left.
      json(res, 502, { error: describeMqError(err), phase: err?.phase, reasonCode: err?.mqrc, completionCode: err?.mqcc });
    }
  });

  return { server, close: () => Promise.all([session.reset(), disSession.reset()]) };
}

module.exports = { createBridge, DELIMITERS };
