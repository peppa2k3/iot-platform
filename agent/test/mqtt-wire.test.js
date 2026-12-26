import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import mqtt from 'mqtt';
import mqttPacket from 'mqtt-packet';
import { startAgentSession } from '../mqtt-session.js';

const base = 'iot/pc-test';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate) {
  for (let i = 0; i < 150; i++) {
    const value = predicate();
    if (value) return value;
    await sleep(20);
  }
  assert.fail('mqtt test timeout waiting for expected packet');
}

test('actual MQTT.js wire reconnect renews CONNECT will and rejects old session messages', { timeout: 12000 }, async t => {
  // Disposable in-process MQTT 3.1.1 responder on a random loopback port.
  // Only test packets and injected synthetic action callbacks: no hardware,
  // production credentials, external brokers or Windows process spawning.
  const sessions = [];
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const session = { socket, packets: [] };
    sessions.push(session);
    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const write = p => socket.write(mqttPacket.generate(p, { protocolVersion: 4 }));
    parser.on('error', () => socket.destroy());
    parser.on('packet', p => {
      session.packets.push(p);
      if (p.cmd === 'connect') write({ cmd: 'connack', returnCode: 0, sessionPresent: false });
      if (p.cmd === 'subscribe') write({ cmd: 'suback', messageId: p.messageId, granted: [1] });
      if (p.cmd === 'publish' && p.qos === 1) write({ cmd: 'puback', messageId: p.messageId });
      if (p.cmd === 'pingreq') write({ cmd: 'pingresp' });
    });
    socket.on('data', data => parser.parse(data));
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  let agent;
  t.after(async () => {
    if (agent) {
      agent.stopHeartbeat();
      await new Promise(resolve => agent.client.end(true, resolve));
    }
    for (const sock of sockets) sock.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const calls = [];
  agent = startAgentSession({
    connect: mqtt.connect, url: `mqtt://127.0.0.1:${server.address().port}`, options: { clientId: 'pc-test' },
    base, tasks: new Map([['lock', () => {}]]), reconnectMs: 50,
    handle: async (data, { bootId }) => { calls.push(data); return { id: data.id, bootId, ok: true }; },
  });
  const frame = (session, bootId, retained = false) => session.socket.write(mqttPacket.generate({
    cmd: 'publish', topic: base + '/cmd', qos: 0, retain: retained, payload: JSON.stringify({ id: 'synthetic-command', bootId }),
  }, { protocolVersion: 4 }));
  const status = session => session?.packets.find(p => p.cmd === 'publish' && p.topic === base + '/status');
  const ack = session => session?.packets.find(p => p.cmd === 'publish' && p.topic === base + '/ack');
  await waitFor(() => status(sessions[0]));
  const first = sessions[0];
  const oldBoot = JSON.parse(status(first).payload).bootId;
  assert.equal(JSON.parse(first.packets.find(p => p.cmd === 'connect').will.payload).bootId, oldBoot);
  frame(first, oldBoot, true);
  await sleep(60);
  assert.equal(calls.length, 0);
  frame(first, oldBoot);
  await waitFor(() => ack(first));
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(ack(first).payload).bootId, oldBoot);
  first.socket.destroy();
  await waitFor(() => status(sessions[1]));
  const second = sessions[1];
  const newBoot = JSON.parse(status(second).payload).bootId;
  assert.notEqual(newBoot, oldBoot);
  assert.equal(JSON.parse(second.packets.find(p => p.cmd === 'connect').will.payload).bootId, newBoot);
  frame(second, oldBoot);
  await sleep(60);
  assert.equal(calls.length, 1);
  frame(second, newBoot);
  await waitFor(() => ack(second));
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(ack(second).payload).bootId, newBoot);
});
