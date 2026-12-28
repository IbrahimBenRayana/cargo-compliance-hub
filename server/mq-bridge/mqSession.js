'use strict';
/**
 * Everything the bridge asks of IBM's MQ client. The library is handed in, so
 * this can be tested without it (it only installs on glibc Linux).
 */

// 4 MB receive buffer — ABI response batches are tens of KB at most.
const GET_BUFFER_BYTES = 4 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Says on an MQ error how far the call had got: 'connect' and 'open' come
 * before anything is put, so a send that failed there never left. It is a new
 * error because ibmmq seals its own.
 */
async function during(phase, call) {
  try {
    return await call();
  } catch (err) {
    throw Object.assign(new Error(err?.message ?? String(err), { cause: err }), { mqrc: err?.mqrc, mqcc: err?.mqcc, phase });
  }
}

/** MQ session: lazy connect, reconnect on the next call after any error. */
class MqSession {
  /** mq is the ibmmq module; keyRepository and qmgr come from the bridge's config. */
  constructor(mq, { qmgr, keyRepository }) {
    this.mq = mq;
    this.qmgr = qmgr;
    this.keyRepository = keyRepository;
    this.conn = null;
    this.queues = new Map(); // name → { hObj, forInput }
  }

  async connect() {
    if (this.conn) return this.conn;
    const { mq } = this;
    const { MQC } = mq;
    const cno = new mq.MQCNO();
    cno.Options = MQC.MQCNO_CLIENT_BINDING;
    const sco = new mq.MQSCO();
    sco.KeyRepository = this.keyRepository;
    cno.SSLConfig = sco;
    this.conn = await during('connect', () => mq.ConnxPromise(this.qmgr, cno));
    return this.conn;
  }

  async open(queueName, forInput) {
    const key = `${queueName}:${forInput ? 'in' : 'out'}`;
    const cached = this.queues.get(key);
    if (cached) return cached;
    const { mq } = this;
    const { MQC } = mq;
    const conn = await this.connect();
    const od = new mq.MQOD();
    od.ObjectName = queueName;
    od.ObjectType = MQC.MQOT_Q;
    // Input handles can also browse, so responses can be read without
    // removing them and deleted by MsgId once the server has stored them.
    const openOptions = forInput
      ? MQC.MQOO_INPUT_AS_Q_DEF | MQC.MQOO_BROWSE | MQC.MQOO_FAIL_IF_QUIESCING
      : MQC.MQOO_OUTPUT | MQC.MQOO_FAIL_IF_QUIESCING;
    const hObj = await during('open', () => mq.OpenPromise(conn, od, openOptions));
    // Another request may have dropped this connection meanwhile.
    if (this.conn === conn) this.queues.set(key, hObj);
    return hObj;
  }

  /** Drop all handles so the next call reconnects from scratch. */
  async reset() {
    const conn = this.conn;
    this.conn = null;
    this.queues.clear();
    if (conn) {
      try {
        await this.mq.DiscPromise(conn);
      } catch {
        /* already broken — that's why we're resetting */
      }
    }
  }

  async put(queueName, text, correlationId) {
    const { mq } = this;
    const { MQC } = mq;
    const hObj = await this.open(queueName, false);
    const mqmd = new mq.MQMD();
    mqmd.Format = MQC.MQFMT_STRING;
    if (correlationId) {
      const corr = Buffer.alloc(24);
      corr.write(String(correlationId).slice(0, 24), 'utf8');
      mqmd.CorrelId = corr;
    }
    const pmo = new mq.MQPMO();
    pmo.Options = MQC.MQPMO_NO_SYNCPOINT | MQC.MQPMO_NEW_MSG_ID | MQC.MQPMO_FAIL_IF_QUIESCING;
    await during('put', () => mq.PutPromise(hObj, mqmd, pmo, Buffer.from(text, 'utf8')));
    return mqmd.MsgId.toString('hex');
  }

  /** One non-blocking get; resolves null when the queue is empty. */
  getOne(queueName) {
    const { mq } = this;
    const { MQC } = mq;
    return this.open(queueName, true).then(
      (hObj) =>
        new Promise((resolve, reject) => {
          const md = new mq.MQMD();
          const gmo = new mq.MQGMO();
          gmo.Options =
            MQC.MQGMO_NO_SYNCPOINT |
            MQC.MQGMO_NO_WAIT |
            MQC.MQGMO_CONVERT |
            MQC.MQGMO_FAIL_IF_QUIESCING;
          gmo.MatchOptions = MQC.MQMO_NONE;
          const buf = Buffer.alloc(GET_BUFFER_BYTES);
          mq.GetSync(hObj, md, gmo, buf, (err, len) => {
            if (err) {
              if (err.mqrc === MQC.MQRC_NO_MSG_AVAILABLE) return resolve(null);
              // Any other warning still took the message off the queue: failing would lose it.
              if (err.mqcc !== MQC.MQCC_WARNING || err.mqrc === MQC.MQRC_TRUNCATED_MSG_FAILED) return reject(err);
            }
            resolve(buf.subarray(0, len).toString('utf8'));
          });
        })
    );
  }

  /**
   * Non-destructive read: browse the first (or next) message. The message
   * stays on the queue until ackById removes it. Resolves null when none.
   */
  browseOne(queueName, first) {
    const { mq } = this;
    const { MQC } = mq;
    return this.open(queueName, true).then(
      (hObj) =>
        new Promise((resolve, reject) => {
          const md = new mq.MQMD();
          const gmo = new mq.MQGMO();
          gmo.Options =
            (first ? MQC.MQGMO_BROWSE_FIRST : MQC.MQGMO_BROWSE_NEXT) |
            MQC.MQGMO_NO_WAIT |
            MQC.MQGMO_CONVERT |
            // Without this, browsing never gets past a message larger than the buffer.
            MQC.MQGMO_ACCEPT_TRUNCATED_MSG |
            MQC.MQGMO_FAIL_IF_QUIESCING;
          gmo.MatchOptions = MQC.MQMO_NONE;
          const buf = Buffer.alloc(GET_BUFFER_BYTES);
          mq.GetSync(hObj, md, gmo, buf, (err, len) => {
            if (err) {
              if (err.mqrc === MQC.MQRC_NO_MSG_AVAILABLE) return resolve(null);
              // A warning is about this one message (for example its text could not be
              // converted): the ones behind it can still be read.
              if (err.mqcc !== MQC.MQCC_WARNING) return reject(err);
            }
            const bytes = buf.subarray(0, len);
            resolve({
              // Copy the MsgId: the library reuses MQMD buffers (ibmmq mqi.js note).
              msgId: Buffer.from(md.MsgId).toString('hex'),
              text: bytes.toString('utf8'),
              raw: bytes.toString('base64'),
              ...(err && { reasonCode: err.mqrc, ccsid: md.CodedCharSetId }),
            });
          });
        })
    );
  }

  /** Destructively remove one message by MsgId. Resolves false when it is already gone. */
  ackById(queueName, msgIdHex) {
    const { mq } = this;
    const { MQC } = mq;
    return this.open(queueName, true).then(
      (hObj) =>
        new Promise((resolve, reject) => {
          const md = new mq.MQMD();
          md.MsgId = Buffer.from(msgIdHex, 'hex');
          const gmo = new mq.MQGMO();
          gmo.Options = MQC.MQGMO_NO_SYNCPOINT | MQC.MQGMO_NO_WAIT | MQC.MQGMO_FAIL_IF_QUIESCING;
          gmo.MatchOptions = MQC.MQMO_MATCH_MSG_ID;
          mq.GetSync(hObj, md, gmo, Buffer.alloc(GET_BUFFER_BYTES), (err) => {
            if (!err) return resolve(true);
            if (err.mqrc === MQC.MQRC_NO_MSG_AVAILABLE) return resolve(false);
            return reject(err);
          });
        })
    );
  }

  /** Poll a queue until a message arrives or timeoutMs elapses. */
  async getWithTimeout(queueName, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const msg = await this.getOne(queueName);
      if (msg !== null) return msg;
      if (Date.now() >= deadline) return null;
      await sleep(500);
    }
  }
}

module.exports = { MqSession, sleep };
