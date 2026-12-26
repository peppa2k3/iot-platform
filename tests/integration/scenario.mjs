/* Isolated, simulated IoT end-to-end test. No device drivers/physical outputs. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const mqtt = require('mqtt');
const root = process.env.TEST_API_URL;
const id = 'esp-ci-01';
const topic = `iot/${id}`;
const deviceUrl = `/api/devices/${id}`;
const env = process.env;
const real = env.TEST_REAL === '1';
assert.equal(root, real ? 'https://localhost:18443' : 'http://127.0.0.1:18080');
assert.equal(env.TEST_MQTT_URL, 'mqtts://localhost:18883');
assert.match(env.COMPOSE_PROJECT_NAME, /^iotci-[a-z0-9-]+$/);
for (const k of ['TEST_ADMIN_PASSWORD', 'TEST_VIEWER_PASSWORD', 'TEST_DEVICE_PASSWORD', 'TEST_DEVICE2_PASSWORD']) {
  assert.match(env[k] ?? '', /^[a-f0-9]{48}$/);
}
const ca = readFileSync(new URL('../../mosquitto/certs/ca.crt', import.meta.url));
const opts = { ca, rejectUnauthorized: true, clean: true, reconnectPeriod: 0, connectTimeout: 5000, protocolVersion: 4 };
async function api(path, { cookie, method = 'GET', body, expected = 200 } = {}) {
  const r = await fetch(root + path, { method, headers: {
    ...(cookie ? { cookie } : {}),
    ...(method !== 'GET' ? { 'content-type': 'application/json', ...(real ? { origin: root } : {}) } : {}),
  }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}), signal: AbortSignal.timeout(15000) });
  assert.equal(r.status, expected, `${method} ${path} returned ${r.status}`);
  const setCookie = r.headers.get('set-cookie');
  if (real && setCookie) assert.match(setCookie, /; Secure(?:;|$)/i);
  return { cookie: setCookie?.split(';')[0], data: r.status === 204 ? undefined : await r.json().catch(() => undefined) };
}
async function eventually(fn, label, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await fn();
    if (result) return result;
    if (Date.now() > end) throw Error(`Timed out waiting: ${label}`);
    await sleep(250);
  }
}
const login = async (username, password) => {
  const result = await api('/api/auth/login', { method: 'POST', body: { username, password } });
  assert.ok(result.cookie);
  return result.cookie;
};
let client, heartbeat, sseController, sseTask;
let session = randomUUID();
let lastSensorState = 'ok';
let led = false;
const received = [];
const sse = [];
let actuationCount = 0;
const completed = new Map();
let autoAck = false;
let autoApply = true;
const pub = (kind, payload, retain = false) => client.publishAsync(`${topic}/${kind}`, JSON.stringify(payload), { qos: 1, retain });
const status = () => pub('status', { online: true, protocolVersion: 2, bootId: session, sensorState: lastSensorState }, true);
const sample = (healthy = true) => {
  lastSensorState = healthy ? 'ok' : 'error';
  return pub('telemetry', { protocolVersion: 2, bootId: session, sensorState: lastSensorState,
    ...(healthy ? { temperature: 24.5, humidity: 53 } : {}), rssi: -47, led, relay: false, fan: false, buzzer: false });
};
const ack = (c, bootId = session) => pub('ack', { id: c.id, bootId, ok: true, state: c.state });
async function startSimulator() {
  client = await mqtt.connectAsync(env.TEST_MQTT_URL, { ...opts, username: id, password: env.TEST_DEVICE_PASSWORD });
  await client.subscribeAsync(`${topic}/cmd`, { qos: 1 });
  client.on('message', async (t, buf, packet) => {
    try {
      assert.equal(t, `${topic}/cmd`);
      const c = JSON.parse(buf);
      received.push(c);
      // Simulated v2 actuator. Only fixed synthetic LED state, never a real GPIO.
      if (packet.retain || c.bootId !== session || c.target !== 'led' || Date.parse(c.expiresAt) <= Date.now()) return;
      if (!completed.has(c.id) && autoApply) {
        completed.set(c.id, c.state);
        led = c.state;
        actuationCount++;
      }
      if (completed.has(c.id) && autoAck) await ack(c);
    } catch (e) { console.error('simulator callback failed:', e.message); process.exitCode = 1; }
  });
}
async function startSse(cookie) {
  sseController = new AbortController();
  const response = await fetch(root + '/api/stream', { headers: { cookie }, signal: sseController.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  sseTask = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, i); buffer = buffer.slice(i + 2);
        const lines = frame.split('\n');
        const name = lines.find(line => line.startsWith('event: '))?.slice(7) ?? 'device';
        const data = lines.filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
        if (data) sse.push({ name, data: JSON.parse(data) });
      }
    }
  })().catch(err => { if (!sseController.signal.aborted) throw err; });
}
let admin, viewer;
const device = async () => (await api('/api/devices', { cookie: admin })).data.find(d => d._id === id);
const history = async () => (await api(deviceUrl + '/telemetry?minutes=60&limit=50', { cookie: admin })).data;
const commands = async () => (await api(deviceUrl + '/commands', { cookie: admin })).data;
const send = async state => (await api(deviceUrl + '/commands', { cookie: admin, method: 'POST', expected: 202,
  body: { target: 'led', state } })).data;
const awaitCommand = (id, predicate) => eventually(async () => (await commands()).find(c => c._id === id && predicate(c)), 'command lifecycle', 25000);
const audit = () => api('/api/audit?limit=100', { cookie: admin }).then(x => x.data);
try {
  // User-facing path from the real Nginx container, plus authorization boundary.
  const home = await fetch(root + '/', { signal: AbortSignal.timeout(10000) });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /id="root"/);
  await api('/api/health');
  await api('/api/devices', { expected: 401 });
  admin = await login(env.TEST_ADMIN_USER ?? 'admin', env.TEST_ADMIN_PASSWORD);
  if (real) {
    const denied = await fetch(root + '/api/auth/logout', {method:'POST',headers:{cookie:admin,origin:'https://invalid-ci.example','content-type':'application/json'},body:'{}'});
    assert.equal(denied.status,403);
    for(const target of ['wake','lock']) await api(deviceUrl+'/commands',{cookie:admin,method:'POST',expected:403,body:{target,state:true}});
    await assert.rejects(mqtt.connectAsync(env.TEST_MQTT_URL,{...opts,username:id,password:env.TEST_DEVICE2_PASSWORD}));
    await assert.rejects(mqtt.connectAsync(env.TEST_MQTT_URL,{...opts,ca:undefined,username:id,password:env.TEST_DEVICE_PASSWORD}));
  }
  await api('/api/users', { cookie: admin, method: 'POST', expected: 201, body: {
    username: 'viewer-ci', password: env.TEST_VIEWER_PASSWORD, role: 'viewer',
  } });
  viewer = await login('viewer-ci', env.TEST_VIEWER_PASSWORD);
  await api('/api/audit', { cookie: viewer, expected: 403 });
  const operatorPassword = randomUUID() + randomUUID();
  await api('/api/users', {cookie:admin, method:'POST', expected:201, body:{
    username:'operator-ci',password:operatorPassword,role:'operator',
  }});
  const operator = await login('operator-ci',operatorPassword);
  await api('/api/users',{cookie:operator, expected:403});
  // Verify authorization before any device session exists; no PC/WoL payload can be sent.
  for (const target of ['lock','wake']) await api(deviceUrl+'/commands',{
    cookie:operator,method:'POST',expected:403,body:{target,state:true},
  });
  await startSse(admin);

  await startSimulator();
  // Reload credentials while the existing MQTT connection remains alive.
  const broker = execFileSync('docker', ['compose', 'ps', '-q', 'mosquitto'], { encoding: 'utf8' }).trim();
  const startedAt = () => execFileSync('docker', ['inspect', '--format', '{{.State.StartedAt}}', broker], { encoding: 'utf8' }).trim();
  const startedBefore = startedAt();
  execFileSync('docker', ['compose', 'exec', '-T', 'mosquitto', 'test', '!', '-e', '/mosquitto/certs/ca.key']);
  let disconnects = 0; client.on('close', () => disconnects++);
  const enrolled = execFileSync('bash', ['scripts/add-device.sh', 'esp-ci-02', '--password-stdin'], {
    input: env.TEST_DEVICE2_PASSWORD + '\n', encoding: 'utf8',
  });
  assert.ok(enrolled !== undefined);
  assert.equal(execFileSync('docker', ['compose', 'ps', '-q', 'mosquitto'], { encoding: 'utf8' }).trim(), broker);
  const second = await mqtt.connectAsync(env.TEST_MQTT_URL, { ...opts, username: 'esp-ci-02', password: env.TEST_DEVICE2_PASSWORD });
  // Existing credentials cannot be overwritten and per-device ACL rejects
  // reports for a different identity. Both identities are synthetic fixtures.
  assert.throws(() => execFileSync('bash', ['scripts/add-device.sh', 'esp-ci-02', '--password-stdin'], {
    input: env.TEST_DEVICE_PASSWORD + '\n', stdio: ['pipe', 'ignore', 'ignore'],
  }));
  assert.throws(() => execFileSync('bash', ['scripts/add-device.sh', 'invalid/id', '--password-stdin'], {
    input: env.TEST_DEVICE_PASSWORD + '\n', stdio: ['pipe', 'ignore', 'ignore'],
  }));
  await second.publishAsync('iot/esp-ci-isolation/status', JSON.stringify({
    online: true, protocolVersion: 2, bootId: randomUUID(), sensorState: 'ok',
  }), { qos: 1 });
  await second.endAsync();
  // A retry connection uses the original password, proving enrollment did not
  // rotate a credential after the duplicate add request.
  const secondAgain = await mqtt.connectAsync(env.TEST_MQTT_URL, { ...opts, username: 'esp-ci-02', password: env.TEST_DEVICE2_PASSWORD });
  await secondAgain.endAsync();
  await sleep(350);
  assert.ok(!(await api('/api/devices', { cookie: admin })).data.some(d => d._id === 'esp-ci-isolation'));
  const roleCheck = execFileSync('docker', ['compose', 'exec', '-T', 'api', 'node', '--input-type=module', '-e', `
    import mongoose from 'mongoose';
    import { connectDb } from './src/db.js';
    await connectDb();
    const result = await mongoose.connection.db.command({ connectionStatus: 1 });
    const roles = result.authInfo.authenticatedUserRoles.map(r => r.role + ':' + r.db).sort();
    if (roles.join(',') !== 'readWrite:iot') throw Error('unexpected database roles');
    await mongoose.disconnect();
  `], { encoding: 'utf8', timeout: 20000 });
  assert.ok(roleCheck !== undefined);
  assert.equal(startedAt(), startedBefore, 'credential enrollment must not restart broker');
  assert.equal(disconnects, 0, 'provisioning must not disconnect existing devices');

  await status(); await sample();
  const initial = await eventually(async () => {
    const d = await device(); return d?.online && d.telemetry?.temperature === 24.5 ? d : false;
  }, 'v2 connection and valid sensor state');
  assert.equal(initial.bootId, session);
  const rows = await eventually(async () => (await history()).length === 1 && await history(), 'persisted telemetry');
  assert.ok(rows[0]._id);
  await eventually(() => sse.some(e => e.name === 'telemetry' && e.data._id === rows[0]._id), 'live persisted telemetry event');
  heartbeat = setInterval(() => status().catch(() => {}), 1000);

  await api(deviceUrl, { cookie: viewer, method: 'PATCH', body: { room: 'CI room' }, expected: 403 });
  await api(deviceUrl + '/commands', { cookie: viewer, method: 'POST', body: { target: 'led', state: true }, expected: 403 });
  await api(deviceUrl, { cookie: admin, method: 'PATCH', body: { name: 'CI fixture', room: 'CI room' } });
  // DHT disconnect must not cause link disconnect or add fabricated readings.
  await sample(false);
  await eventually(async () => { const d = await device(); return d?.online && d.sensorState === 'error'; }, 'sensor error with live link');
  await sleep(11000); // exceeds OFFLINE_AFTER_SEC; regular heartbeat keeps the connection live
  assert.equal((await device()).online, true);
  assert.equal((await history()).length, 1);
  const stale = await api(deviceUrl + '/commands', { method: 'POST', cookie: admin,
    expected: 409, body: { target: 'led', state: true } });
  assert.equal(stale.data.error, 'state_unknown');
  // Actual device operation: refresh known output states periodically even when
  // the DHT sensor cannot supply a fresh measurement.
  clearInterval(heartbeat);
  await sample(false);
  await eventually(async () => (await device()).controlReady, 'fresh actuator capabilities');
  heartbeat = setInterval(async () => {
    try { await status(); await sample(false); } catch {}
  }, 1000);
  console.log('PASS: TLS enroll/reload, authentication, role gates, SSE telemetry and sensor-vs-link health');

  // Lose the first ACK, retry same ID/session; only one synthetic actuation.
  const c = await send(true);
  assert.equal(c.bootId, session);
  await eventually(() => received.some(x => x.id === c._id), 'initial command delivery');
  assert.equal(actuationCount, 1);
  const competing = await api(deviceUrl+'/commands',{cookie:admin,method:'POST',expected:409,body:{target:'led',state:false}});
  assert.equal(competing.data.error,'command_pending');
  const first = received.find(x => x.id === c._id);
  assert.ok(Date.parse(first.expiresAt) > Date.now());
  await ack(first, randomUUID()); // cross-session ACK must be ignored
  await sleep(400);
  assert.equal((await commands()).find(x => x._id === c._id).status, 'pending');
  autoAck = true;
  await awaitCommand(c._id, x => x.status === 'acked');
  const deliveries = received.filter(x => x.id === c._id);
  assert.ok(deliveries.length >= 2, 'retry is exercised');
  assert.ok(deliveries.every(x => x.issuedAt === first.issuedAt && x.expiresAt === first.expiresAt && x.bootId === first.bootId));
  assert.equal(actuationCount, 1, 'replayed delivery must not reapply');
  await eventually(async () => (await device()).telemetry?.led === true, 'ACK state feedback');

  // No ACK / no actual action, command must terminate. Late ACK stays ignored.
  autoAck = false; autoApply = false;
  const c2 = await send(false);
  const terminal = await awaitCommand(c2._id, x => x.status !== 'pending');
  assert.ok(['expired', 'timeout', 'interrupted'].includes(terminal.status));
  const beforeLate = received.filter(x => x.id === c2._id).length;
  const body2 = received.find(x => x.id === c2._id);
  assert.ok(body2);
  await ack(body2);
  await sleep(1500);
  assert.equal((await commands()).find(x => x._id === c2._id).status, terminal.status);
  assert.equal(received.filter(x => x.id === c2._id).length, beforeLate);
  assert.equal(actuationCount, 1);
  assert.equal((await device()).telemetry?.led, true);

  // New connection/session invalidates old pending commands, and replay
  // cannot cross session boundaries. Only subsequent fresh capabilities allow control.
  const c3 = await send(false);
  await eventually(() => received.some(x => x.id === c3._id), 'old-session command');
  const old = received.find(x => x.id === c3._id);
  clearInterval(heartbeat);
  await client.endAsync();
  session = randomUUID();
  await startSimulator();
  await status(); await sample(false);
  await eventually(async () => (await device()).bootId === session, 'new device session');
  await awaitCommand(c3._id, x => x.status === 'interrupted');
  await ack(old, old.bootId);
  await sleep(4500);
  assert.equal((await commands()).find(x => x._id === c3._id).status, 'interrupted');
  assert.equal(received.filter(x => x.id === c3._id).length, 1, 'do not retry old session');
  console.log('PASS: command retry ID/expiry, late/cross-session ACK, reconnect interruption and simulated state feedback');

  const events = await eventually(async () => {
    const a = await audit(); return ['user.create', 'device.update', 'command.accept', 'command.acked', 'command.interrupted']
      .every(action => a.some(e => e.action === action)) && a;
  }, 'bounded audit persistence');
  assert.ok(events.length <= 100);
  assert.ok(events.some(e => e.action === 'command.acked' && e.commandId === c._id));

  // Stop live reports but leave retained online state in broker. Restart only API
  // in this isolated project; verify retained replay cannot freshen lastSeen.
  const lastSeen = (await device()).lastSeen;
  sseController.abort(); await sseTask; sseController = undefined;
  execFileSync('docker', ['compose', 'restart', 'api'], { stdio: 'ignore' });
  await eventually(async () => {
    try { return (await fetch(root + '/api/health', { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
  }, 'API healthy after restart', 45000);
  const response = await fetch(root + deviceUrl + '/commands', { method: 'POST', headers: { cookie: admin, 'content-type': 'application/json', ...(real ? { origin:root } : {}) },
    body: JSON.stringify({ target: 'led', state: false }), signal: AbortSignal.timeout(5000) });
  assert.ok([409, 503].includes(response.status), 'retained online client may not receive new commands without fresh heartbeat');
  await eventually(async () => (await device()).online === false, 'retained online expires', 25000);
  assert.equal((await device()).lastSeen, lastSeen, 'retained packet must not refresh lastSeen');
  assert.ok((await history()).some(r=>r._id===rows[0]._id),'telemetry survives API restart');
  assert.equal((await device()).name,'CI fixture','device metadata survives API restart');
  if(real) await api(deviceUrl+'/commands',{cookie:admin,method:'POST',expected:400,body:{target:'invalid',state:true}});
  await status(); await sample();
  await eventually(async () => { const d = await device(); return d?.online && d.sensorState === 'ok'; }, 'fresh link report after API restart');
  console.log('PASS: bounded audit, API/broker reconnect state, retained status cannot resurrect offline device');
} finally {
  clearInterval(heartbeat);
  if (sseController) { sseController.abort(); await sseTask; }
  if (client) await client.endAsync();
}
