'use strict';
/** Business queue pairs (docs/specs/air-ams-native.md). Run with: node --test */
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveChannels, pickChannel, rawToLines } = require('./channels.js');

const ABI = { MQ_SEND_QUEUE: 'ABI.IN', MQ_RECEIVE_QUEUE: 'ABI.OUT' };

test('without air queues: abi only, air answers 503, no problems', () => {
  const ch = resolveChannels(ABI);
  assert.deepEqual(ch.problems, []);
  assert.equal(ch.air, null);
  assert.equal(pickChannel(ch, undefined).channel.send, 'ABI.IN');
  assert.equal(pickChannel(ch, 'abi').channel.receive, 'ABI.OUT');
  assert.equal(pickChannel(ch, 'air').status, 503);
  assert.equal(pickChannel(ch, 'air').code, 'CHANNEL_NOT_CONFIGURED');
});

test('with both air queues: a raw second pair', () => {
  const ch = resolveChannels({ ...ABI, MQ_AIR_SEND_QUEUE: 'AIR.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' });
  assert.deepEqual(ch.problems, []);
  assert.deepEqual(pickChannel(ch, 'air').channel, { name: 'air', send: 'AIR.IN', receive: 'AIR.OUT', raw: true, maxText: 1024 * 1024 });
  assert.equal(pickChannel(ch, 'abi').channel.raw, false);
});

test('half-configured or overlapping air queues refuse to start', () => {
  assert.equal(resolveChannels({ ...ABI, MQ_AIR_SEND_QUEUE: 'AIR.IN' }).problems.length, 1);
  assert.equal(resolveChannels({ ...ABI, MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' }).problems.length, 1);
  assert.equal(resolveChannels({ ...ABI, MQ_AIR_SEND_QUEUE: 'ABI.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' }).problems.length, 1);
});

test('a bridge can serve air alone, when CBP gives air its own connection', () => {
  const ch = resolveChannels({ MQ_AIR_SEND_QUEUE: 'AIR.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' });
  assert.deepEqual(ch.problems, []);
  assert.equal(pickChannel(ch, 'air').channel.send, 'AIR.IN');
  assert.equal(pickChannel(ch, undefined).status, 503);
  assert.equal(pickChannel(ch, 'abi').code, 'CHANNEL_NOT_CONFIGURED');
});

test('DIS queues are a third raw pair, with room for a file', () => {
  const DIS = { MQ_DIS_SEND_QUEUE: 'DIS.IN', MQ_DIS_RECEIVE_QUEUE: 'DIS.OUT' };
  assert.equal(pickChannel(resolveChannels(ABI), 'dis').code, 'CHANNEL_NOT_CONFIGURED');
  const ch = resolveChannels({ ...ABI, ...DIS });
  assert.deepEqual(ch.problems, []);
  assert.deepEqual(pickChannel(ch, 'dis').channel, { name: 'dis', send: 'DIS.IN', receive: 'DIS.OUT', raw: true, maxText: 20 * 1024 * 1024 });
  assert.deepEqual(resolveChannels(DIS).problems, []);
  assert.equal(resolveChannels({ ...ABI, MQ_DIS_SEND_QUEUE: 'DIS.IN' }).problems.length, 1);
  assert.equal(resolveChannels({ ...ABI, ...DIS, MQ_DIS_RECEIVE_QUEUE: 'ABI.OUT' }).problems.length, 1);
  assert.equal(resolveChannels({ ...DIS, MQ_AIR_SEND_QUEUE: 'DIS.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' }).problems.length, 1);
});

test('no queues at all, or half of the ABI pair, refuses to start', () => {
  assert.equal(resolveChannels({}).problems.length, 1);
  assert.equal(resolveChannels({ MQ_SEND_QUEUE: 'ABI.IN' }).problems.length, 1);
  assert.equal(resolveChannels({ MQ_SEND_QUEUE: 'ABI.IN', MQ_AIR_SEND_QUEUE: 'AIR.IN', MQ_AIR_RECEIVE_QUEUE: 'AIR.OUT' }).problems.length, 1);
});

test('an unknown channel is a 400', () => {
  assert.equal(pickChannel(resolveChannels(ABI), 'ocean').status, 400);
});

test('raw air text keeps blank lines and control characters', () => {
  const wire = '\r\n\x01WASUSCR\r\n.ABCDEFG \r\n\x02FSQ\r\nFSQ/02\r\n\x03';
  assert.deepEqual(rawToLines(wire), ['', '\x01WASUSCR', '.ABCDEFG ', '\x02FSQ', 'FSQ/02', '\x03']);
  assert.equal(rawToLines(wire).join('\r\n'), wire);
});
