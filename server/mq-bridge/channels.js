'use strict';
/**
 * Business queue pairs the bridge serves (docs/specs/air-ams-native.md).
 *
 *   abi  ABI (CATAIR) traffic: MQ_SEND_QUEUE / MQ_RECEIVE_QUEUE.
 *   air  ACE Air Manifest (CAMIR-Air): MQ_AIR_SEND_QUEUE / MQ_AIR_RECEIVE_QUEUE.
 *   dis  Document Image System (docs/specs/dis.md): MQ_DIS_SEND_QUEUE /
 *        MQ_DIS_RECEIVE_QUEUE.
 *
 * A bridge serves any of them: air can share the ABI connection, or
 * have a bridge of its own when CBP gives it a separate one. Calls for a pair
 * that is not set answer 503.
 *
 * Queue names come from the environment only, never from code. Air messages
 * are raw text (the whole Type-B message, CRLF and control characters kept),
 * not 80-column records, so the air pair is marked `raw`. So is dis: one XML
 * document with a file in it, which is why it alone may be large.
 */
const MB = 1024 * 1024;
/** Longest text one message may have. A 10 MB file is 14 MB of DIS message. */
const MAX_TEXT = { air: 1 * MB, dis: 20 * MB };

function resolveChannels(env) {
  const get = (name) => {
    const v = env[name];
    return v === undefined || v === '' ? '' : String(v).trim();
  };
  const problems = [];
  const abiSend = get('MQ_SEND_QUEUE');
  const abiReceive = get('MQ_RECEIVE_QUEUE');
  const airSend = get('MQ_AIR_SEND_QUEUE');
  const airReceive = get('MQ_AIR_RECEIVE_QUEUE');
  const disSend = get('MQ_DIS_SEND_QUEUE');
  const disReceive = get('MQ_DIS_RECEIVE_QUEUE');
  let abi = null;
  let air = null;
  let dis = null;
  if (abiSend && abiReceive) abi = { name: 'abi', send: abiSend, receive: abiReceive, raw: false };
  else if (abiSend || abiReceive) problems.push('set both MQ_SEND_QUEUE and MQ_RECEIVE_QUEUE, or neither');
  else if (!airSend && !airReceive && !disSend && !disReceive) problems.push('no queues are configured (MQ_SEND_QUEUE / MQ_RECEIVE_QUEUE)');
  if (airSend || airReceive) {
    if (!airSend || !airReceive) {
      problems.push('set both MQ_AIR_SEND_QUEUE and MQ_AIR_RECEIVE_QUEUE, or neither');
    } else if (airSend === abiSend || airReceive === abiReceive) {
      problems.push('the air queues must differ from the ABI queues');
    } else {
      air = { name: 'air', send: airSend, receive: airReceive, raw: true, maxText: MAX_TEXT.air };
    }
  }
  if (disSend || disReceive) {
    if (!disSend || !disReceive) {
      problems.push('set both MQ_DIS_SEND_QUEUE and MQ_DIS_RECEIVE_QUEUE, or neither');
    } else if ([abiSend, airSend].includes(disSend) || [abiReceive, airReceive].includes(disReceive)) {
      problems.push('the DIS queues must differ from the ABI and air queues');
    } else {
      dis = { name: 'dis', send: disSend, receive: disReceive, raw: true, maxText: MAX_TEXT.dis };
    }
  }
  return { abi, air, dis, problems };
}

/**
 * The queue pair a request names. Returns { channel } or { status, error }.
 * No channel means abi, so existing callers are unchanged.
 */
function pickChannel(channels, requested) {
  const name = requested === undefined || requested === null || requested === '' ? 'abi' : String(requested);
  if (name === 'abi') {
    if (!channels.abi) return { status: 503, code: 'CHANNEL_NOT_CONFIGURED', error: 'ABI queues are not configured on this bridge (MQ_SEND_QUEUE / MQ_RECEIVE_QUEUE)' };
    return { channel: channels.abi };
  }
  if (name === 'air') {
    if (!channels.air) return { status: 503, code: 'CHANNEL_NOT_CONFIGURED', error: 'air queues are not configured on this bridge (MQ_AIR_SEND_QUEUE / MQ_AIR_RECEIVE_QUEUE)' };
    return { channel: channels.air };
  }
  if (name === 'dis') {
    if (!channels.dis) return { status: 503, code: 'CHANNEL_NOT_CONFIGURED', error: 'DIS queues are not configured on this bridge (MQ_DIS_SEND_QUEUE / MQ_DIS_RECEIVE_QUEUE)' };
    return { channel: channels.dis };
  }
  return { status: 400, code: 'UNKNOWN_CHANNEL', error: `unknown channel '${name}' (abi|air|dis)` };
}

/** Raw payloads keep every line, blank ones included, so the Type-B header survives. */
function rawToLines(text) {
  return text.split(/\r?\n/);
}

module.exports = { resolveChannels, pickChannel, rawToLines };
