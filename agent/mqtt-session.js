import { randomUUID } from 'node:crypto';

// Injectable transport for tests. One new nonce per MQTT transport connection;
// retained status alone never gives a prior session permission to act.
export function startAgentSession({ connect, url, options, base, handle, tasks, log = () => {}, makeId = randomUUID, heartbeatMs = 10000, reconnectMs = 5000 }) {
  let bootId = makeId(), subscribed = false;
  const will = () => JSON.stringify({ online: false, protocolVersion: 2, bootId });
  const client = connect(url, {
    ...options, clean: true, reconnectPeriod: reconnectMs, connectTimeout: 10000,
    queueQoSZero: false, resubscribe: false,
    will: { topic: `${base}/status`, payload: will(), qos: 1, retain: true },
  });
  const send = (kind, data, opts) => client.connected && client.publish(`${base}/${kind}`, JSON.stringify(data), opts);
  const heartbeat = () => {
    if (!subscribed) return;
    // QoS0 heartbeat/state samples are intentionally not queued on reconnect.
    send('status', { online: true, protocolVersion: 2, bootId, sensorState: 'unknown' }, { qos: 0, retain: true });
    send('telemetry', { protocolVersion: 2, bootId, sensorState: 'unknown', tasks: [...tasks.keys()] }, { qos: 0 });
  };
  client.on('close', () => { subscribed = false; });
  // MQTT.js emits 'reconnect' before constructing the next CONNECT packet.
  client.on('reconnect', () => {
    subscribed = false;
    bootId = makeId();
    client.options.will.payload = will();
  });
  client.on('connect', () => {
    log('đã kết nối');
    const session = bootId;
    client.subscribe(`${base}/cmd`, { qos: 1 }, (error, grants) => {
      if (session !== bootId || !client.connected) return;
      subscribed = !error && grants?.some(g => g.topic === `${base}/cmd` && g.qos === 1);
      if (!subscribed) log('subscribe lỗi');
      else heartbeat();
    });
  });
  client.on('error', () => log('mqtt: lỗi kết nối'));
  const timer = setInterval(heartbeat, heartbeatMs);
  client.on('message', async (topic, buf, packet) => {
    if (!subscribed || topic !== `${base}/cmd` || buf.length > 1024 || packet.retain) return;
    const session = bootId;
    try {
      const data = JSON.parse(buf.toString('utf8'));
      if (data?.bootId !== session) return;
      const result = await handle(data, { bootId: session, retained: packet.retain });
      // No ACK from old session after reconnect during execution.
      if (result && session === bootId && subscribed) {
        log(result.ok ? 'lệnh hoàn tất' : 'lệnh từ chối hoặc không xác định');
        send('ack', result, { qos: 1 });
      }
    } catch { log('bỏ qua message không hợp lệ'); }
  });
  return { client, stopHeartbeat: () => clearInterval(timer) };
}
