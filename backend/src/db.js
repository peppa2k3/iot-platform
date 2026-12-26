import mongoose from 'mongoose';
import { config } from './config.js';
import { log } from './core.js';

export const Device = mongoose.model('Device', new mongoose.Schema({
  _id: String, online: Boolean, lastSeen: Date, telemetry: Object,
  name: String, room: String, tempMax: Number, humMax: Number,
}, { versionKey: false }));

const t = new mongoose.Schema({ deviceId: String, temperature: Number, humidity: Number, rssi: Number,
  ts: { type: Date, default: Date.now, expires: config.RETENTION_DAYS * 86400 } }, { versionKey: false });
t.index({ deviceId: 1, ts: -1 });
export const Telemetry = mongoose.model('Telemetry', t);

export async function connectDb() {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 30000)) {
    try { return await mongoose.connect(config.MONGO_URL, { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 20000 }); }
    catch (err) { log.warn({ err: err.message, delay }, 'mongo retry'); await new Promise(r => setTimeout(r, delay)); }
  }
}
