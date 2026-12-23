'use strict';
/**
 * Business queue pairs the bridge serves (docs/specs/air-ams-native.md).
 *
 *   abi  ABI (CATAIR) traffic: MQ_SEND_QUEUE / MQ_RECEIVE_QUEUE. Required.
 *   air  ACE Air Manifest (CAMIR-Air): MQ_AIR_SEND_QUEUE / MQ_AIR_RECEIVE_QUEUE.
 *        Optional: CBP has not assigned our Air AMS queues yet. Unset means
 *        every air call answers 503 and ABI behaves exactly as before.
 *
 * Queue names come from the environment only, never from code. Air messages
 * are raw text (the whole Type-B message, CRLF and control characters kept),
 * not 80-column records, so the air pair is marked `raw`.
 */

function resolveChannels(env) {
  const get = (name) => {
    const v = env[name];
    return v === undefined || v === '' ? '' : String(v).trim();
  };
  const problems = [];
  const abi = { name: 'abi', send: get('MQ_SEND_QUEUE'), receive: get('MQ_RECEIVE_QUEUE'), raw: false };
  const airSend = get('MQ_AIR_SEND_QUEUE');
  const airReceive = get('MQ_AIR_RECEIVE_QUEUE');
  let air = null;
  if (airSend || airReceive) {
    if (!airSend || !airReceive) {
      problems.push('set both MQ_AIR_SEND_QUEUE and MQ_AIR_RECEIVE_QUEUE, or neither');
    } else if (airSend === abi.send || airReceive === abi.receive) {
      problems.push('the air queues must differ from the ABI queues');
    } else {
      air = { name: 'air', send: airSend, receive: airReceive, raw: true };
    }
  }
  return { abi, air, problems };
}

/**
 * The queue pair a request names. Returns { channel } or { status, error }.
 * No channel means abi, so existing callers are unchanged.
 */
function pickChannel(channels, requested) {
  const name = requested === undefined || requested === null || requested === '' ? 'abi' : String(requested);
  if (name === 'abi') return { channel: channels.abi };
  if (name === 'air') {
    if (!channels.air) return { status: 503, code: 'CHANNEL_NOT_CONFIGURED', error: 'air queues are not configured on this bridge (MQ_AIR_SEND_QUEUE / MQ_AIR_RECEIVE_QUEUE)' };
    return { channel: channels.air };
  }
  return { status: 400, code: 'UNKNOWN_CHANNEL', error: `unknown channel '${name}' (abi|air)` };
}

/** Air payloads keep every line, blank ones included, so the Type-B header survives. */
function rawToLines(text) {
  return text.split(/\r?\n/);
}

module.exports = { resolveChannels, pickChannel, rawToLines };
