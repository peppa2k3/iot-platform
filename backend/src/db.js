import mongoose from 'mongoose';
import { config } from './config.js';
import { log } from './core.js';

const device = new mongoose.Schema({
  _id: String, online: {type:Boolean, default:false}, lastSeen: Date, telemetry: Object,
  retiredBootIds:{type:[String],default:undefined}, binding:Object, manifest:Object, policyRevision:String,
  protocolVersion: Number, bootId: String, presenceEpoch: String, reportEpoch: String,
  lastReportAt: Date, lastTelemetryAt: Date, sensorState: String,
  name: String, room: String, location: String, group: String, commissioned: {type:Boolean,default:false},
  enrolledAt: Date, enrollmentSeenAt: Date, firstSeen: Date, blockedBootId: String,
  tempMax: Number, humMax: Number,
}, { versionKey: false });
device.index({online:1,lastSeen:1});
export const Device = mongoose.model('Device', device);
const t = new mongoose.Schema({ deviceId: String, temperature: Number, humidity: Number, rssi: Number,
  ts: { type: Date, default: Date.now, expires: config.RETENTION_DAYS * 86400 } }, { versionKey: false });
t.index({ deviceId: 1, ts: -1, _id:-1 });
export const Telemetry = mongoose.model('Telemetry', t);

export async function connectDb() {
  const uri = config.MONGO_URL ?? `mongodb://${config.MONGO_HOST}:${config.MONGO_PORT}/${config.MONGO_DB}`;
  const auth = config.MONGO_URL ? {} : {user:config.MONGO_USER,pass:config.MONGO_PASSWORD,authSource:config.MONGO_DB};
  for (let delay = 1000; ; delay = Math.min(delay * 2, 30000)) {
    try { return await mongoose.connect(uri, { ...auth, maxPoolSize:10,minPoolSize:0,waitQueueTimeoutMS:5000,serverSelectionTimeoutMS: 5000, socketTimeoutMS: 20000 }); }
    catch (err) { log.warn({ errorType: err.name, delay }, 'mongo retry'); await new Promise(r => setTimeout(r, delay)); }
  }
}
