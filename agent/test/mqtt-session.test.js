import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startAgentSession } from '../mqtt-session.js';

const FIRST = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';
const base = 'iot/pc-test';
const tick = () => new Promise(resolve => setImmediate(resolve));
function mock(t, { handle = async (data, { bootId }) => ({ id: data.id, bootId, ok: true }) } = {}) {
  const choices = [FIRST, SECOND];
  const client = new EventEmitter();
  const published = [], subscriptions = [];
  const calls = [];
  const { stopHeartbeat } = startAgentSession({
    connect(_url, opts) {
      client.options = opts;
      client.subscribe = (topic, qos, cb) => subscriptions.push({ topic, qos, cb });
      client.publish = (topic, payload, options) => published.push({ topic, body: JSON.parse(payload), ...options });
      return client;
    },
    base, url: 'mqtts://mock.invalid:8883', options: {}, handle: (...args) => { calls.push(args); return handle(...args); },
    tasks: new Map([['lock', () => {}]]), makeId: () => choices.shift(), heartbeatMs: 60000,
  });
  t.after(stopHeartbeat);
  const open = () => { client.connected = true; client.emit('connect'); };
  const grant = () => subscriptions.at(-1).cb(null, [{ topic: base + '/cmd', qos: 1 }]);
  const command = (bootId, retained = false) => client.emit('message', base + '/cmd', Buffer.from(JSON.stringify({ id: 'simulated-id', bootId })), { retain: retained });
  const reconnect = () => { client.connected = false; client.emit('close'); client.emit('reconnect'); open(); grant(); };
  return { client, published, subscriptions, open, grant, command, reconnect, calls };
}
test('heartbeat and commands wait for subscription; reconnect changes session and will', async t => {
  const m = mock(t);
  assert.equal(JSON.parse(m.client.options.will.payload).bootId, FIRST);
  assert.equal(m.client.options.clean, true);
  assert.equal(m.client.options.resubscribe, false);
  m.open(); m.command(FIRST); await tick();
  assert.equal(m.calls.length, 0); assert.equal(m.published.length, 0);
  m.grant();
  assert.equal(m.published[0].body.bootId, FIRST); assert.equal(m.published[0].retain, true);
  assert.equal(m.published[1].body.sensorState, 'unknown');
  m.command(FIRST, true); m.command(SECOND); await tick();
  assert.equal(m.calls.length, 0);
  m.command(FIRST); await tick();
  assert.equal(m.calls.length, 1); assert.equal(m.published.at(-1).topic, base + '/ack');
  m.reconnect();
  assert.equal(JSON.parse(m.client.options.will.payload).bootId, SECOND);
  assert.equal(m.published.at(-1).body.bootId, SECOND);
  m.command(FIRST); await tick(); assert.equal(m.calls.length, 1);
  m.command(SECOND); await tick(); assert.equal(m.calls.length, 2);
});
test('no ACK queued from execution started in prior connection', async t => {
  let complete;
  const m = mock(t, { handle: (data, { bootId }) => new Promise(resolve => {
    complete = () => resolve({ id: data.id, bootId, ok: true });
  }) });
  m.open(); m.grant(); m.command(FIRST);
  assert.equal(m.calls.length, 1);
  m.reconnect(); complete(); await tick();
  assert.equal(m.published.some(p => p.topic === base + '/ack'), false);
});
test('failed or downgraded subscription does not expose session as ready', async t => {
  const m = mock(t);
  m.open();
  m.subscriptions.at(-1).cb(null, [{ topic: base + '/cmd', qos: 0 }]);
  m.command(FIRST); await tick();
  assert.equal(m.published.length, 0); assert.equal(m.calls.length, 0);
});
