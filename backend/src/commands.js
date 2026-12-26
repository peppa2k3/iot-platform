import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { log, bus } from './core.js';
import { Device } from './db.js';

const ACK_TIMEOUT_MS = 4000, MAX_ATTEMPTS = 3;
const schema = new mongoose.Schema({
  _id: String, deviceId: String, target: String, state: Boolean, user: String,
  status: { type: String, default: 'pending' }, attempts: { type: Number, default: 1 }, error: String,
  createdAt: { type: Date, default: Date.now }, sentAt: { type: Date, default: Date.now }, doneAt: Date,
}, { versionKey: false });
schema.index({ deviceId: 1, createdAt: -1 });
// mỗi thiết bị + đầu ra chỉ có 1 lệnh đang chờ
schema.index({ deviceId: 1, target: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
export const Command = mongoose.model('Command', schema);

export const PC_TASK = /^(lock|shutdown|app:)/;
export const commandBody = z.object({ target: z.string().regex(/^(led|buzzer|relay|fan|wake|lock|shutdown|app:[a-z0-9-]{1,24})$/), state: z.boolean() }).strict();
export const ackSchema = z.object({ id: z.string().uuid(), ok: z.boolean(), state: z.boolean().optional(), error: z.string().max(80).optional() });
export const httpError = (status, code) => Object.assign(new Error(code), { status, code });

const publish = (client, c) => client.publish(`iot/${c.deviceId}/cmd`,
  JSON.stringify({ id: c._id, target: c.target, state: c.state }), { qos: 1, retain: false },
  err => err && log.warn({ err: err.message, id: c._id }, 'publish lỗi'));

export async function sendCommand(client, deviceId, body, user) {
  if (!client.connected) throw httpError(503, 'mqtt_unavailable');
  const device = await Device.findById(deviceId).lean();
  if (!device) throw httpError(404, 'device_not_found');
  if (!device.online) throw httpError(409, 'device_offline');
  const tasks = device.telemetry?.tasks;
  const supported = PC_TASK.test(body.target) ? body.state && tasks?.includes(body.target)
    : !tasks && (['led', 'buzzer'].includes(body.target) || device.telemetry?.[body.target] !== undefined);
  if (!supported) throw httpError(409, 'unsupported');
  let cmd;
  try { cmd = (await Command.create({ _id: randomUUID(), deviceId, user, ...body })).toObject(); }
  catch (e) { throw e.code === 11000 ? httpError(409, 'command_pending') : e; }
  publish(client, cmd);
  log.info({ id: cmd._id, deviceId, user, ...body }, 'command');
  bus.emit('command', cmd);
  return cmd;
}

export async function handleAck(deviceId, ack) {
  const cmd = await Command.findOneAndUpdate({ _id: ack.id, deviceId, status: 'pending' },
    { status: ack.ok ? 'acked' : 'failed', error: ack.error, doneAt: new Date() }, { new: true }).lean();
  if (!cmd) return; // ACK trùng hoặc đã quá hạn
  bus.emit('command', cmd);
  if (ack.ok && ack.state !== undefined) {
    const d = await Device.findByIdAndUpdate(deviceId, { [`telemetry.${cmd.target}`]: ack.state }, { new: true }).lean();
    if (d) bus.emit('device', d);
  }
}

export function startRetry(client) {
  setInterval(async () => {
    try {
      const filter = { status: 'pending', sentAt: { $lt: new Date(Date.now() - ACK_TIMEOUT_MS) } };
      for (const c of await Command.find(filter).lean()) {
        const retry = c.attempts < MAX_ATTEMPTS && Date.now() - c.createdAt < 20000;
        if (retry && !client.connected) continue;
        const u = await Command.findOneAndUpdate({ _id: c._id, ...filter }, retry
          ? { sentAt: new Date(), $inc: { attempts: 1 } }
          : { status: 'timeout', doneAt: new Date() }, { new: true }).lean();
        if (!u) continue;
        if (retry) publish(client, u);
        bus.emit('command', u);
      }
    } catch (err) { log.error({ err: err.message }, 'retry'); }
  }, 1000);
}
