import mqtt from 'mqtt';
import { z } from 'zod';
import { config } from './config.js';
import { log, bus } from './core.js';
import { Device, Telemetry } from './db.js';
import { ackSchema, handleAck, startRetry } from './commands.js';

const schemas = {
  telemetry: z.union([z.object({ tasks: z.array(z.string().regex(/^(lock|shutdown|app:[a-z0-9-]{1,24})$/)).max(20) }), z.object({ wake: z.boolean().optional(), temperature: z.number().min(-40).max(125), humidity: z.number().min(0).max(100), rssi: z.number().int().optional(), led: z.boolean().optional(), buzzer: z.boolean().optional(),
    relay: z.boolean().optional(), fan: z.boolean().optional() })]),
  ack: ackSchema,
  status: z.object({ online: z.boolean() }),
};
const TOPIC = /^iot\/([a-z0-9-]{3,32})\/(telemetry|status|ack)$/;

export function startMqtt() {
  const client = mqtt.connect(config.MQTT_URL, { username: 'backend', password: config.MQTT_PASSWORD,
    reconnectPeriod: 3000, connectTimeout: 10000 });
  client.on('connect', () => client.subscribe(['iot/+/telemetry', 'iot/+/status', 'iot/+/ack'], { qos: 1 }, e => e && log.error(e)));
  client.on('error', err => log.error({ err: err.message }, 'mqtt'));
  client.on('message', async (topic, buf, packet) => {
    try {
      const [, id, kind] = topic.match(TOPIC) ?? [];
      if (!id) return;
      const data = schemas[kind].parse(JSON.parse(buf.toString()));
      if (kind === 'ack') return await handleAck(id, data);
      const set = kind === 'status' ? { online: data.online } : { online: true, telemetry: data, lastSeen: new Date() };
      // status retained được phát lại khi backend khởi động: không coi là tín hiệu sống
      if (kind === 'status' && data.online && !packet.retain) set.lastSeen = new Date();
      if (kind === 'telemetry' && !data.tasks) await Telemetry.create({ deviceId: id, ...data });
      const device = await Device.findByIdAndUpdate(id, set, { upsert: true, new: true }).lean();
      bus.emit('device', device);
    } catch (err) { log.warn({ topic, err: err.message }, 'bỏ qua message'); }
  });
  setInterval(async () => {
    try {
      const filter = { online: true, lastSeen: { $lt: new Date(Date.now() - config.OFFLINE_AFTER_SEC * 1000) } };
      for (const d of await Device.find(filter).lean()) {
        const u = await Device.findOneAndUpdate({ _id: d._id, ...filter }, { online: false }, { new: true }).lean();
        if (u) bus.emit('device', u);
      }
    } catch (err) { log.error({ err: err.message }, 'offline sweep'); }
  }, 5000);
  startRetry(client);
  return client;
}
