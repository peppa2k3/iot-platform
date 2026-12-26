import mongoose from 'mongoose';
import { config } from './config.js';
import { credentialRegistryEnabled,isEnrolledDevice } from './provisioner.js';
import { isFresh } from './protocol.js';
import { log, bus } from './core.js';

const schema = new mongoose.Schema({
  deviceId: String, type: String, value: Number, open: { type: Boolean, default: true },
  openedAt: { type: Date, default: Date.now }, resolvedAt: Date, ackedBy: String,
}, { versionKey: false });
schema.index({ deviceId: 1, type: 1 }, { unique: true, partialFilterExpression: { open: true } });
schema.index({resolvedAt:1},{expireAfterSeconds:config.RETENTION_DAYS*86400});
export const Alert = mongoose.model('Alert', schema);

const TEXT = { temp_high: 'Nhiệt độ cao', hum_high: 'Độ ẩm cao', offline: 'Mất kết nối' };

async function telegram(text) {
  if (!config.TELEGRAM_BOT_TOKEN || !config.TELEGRAM_CHAT_ID) return;
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ chat_id: config.TELEGRAM_CHAT_ID, text }) });
      if (r.ok) return;
      log.warn({ status: r.status, i }, 'telegram lỗi');
    } catch (e) { log.warn({ err: e.name, i }, 'telegram lỗi'); }
    await new Promise(res => setTimeout(res, 2000 * i));
  }
}

async function set(d, type, bad, clear, value) {
  const key = { deviceId: d._id, type, open: true };
  if (bad) {
    try {
      const a = await Alert.create({ ...key, value });
      bus.emit('alert', a.toObject());
      telegram(`⚠️ ${d.name || d._id}: ${TEXT[type]}${value == null ? '' : ` (${value})`}`);
    } catch (e) { if (e.code !== 11000) throw e; }
  } else if (clear) {
    const a = await Alert.findOneAndUpdate(key, { open: false, resolvedAt: new Date() }, { returnDocument: 'after' }).lean();
    if (a) { bus.emit('alert', a); telegram(`✅ ${d.name || d._id}: hết ${TEXT[type].toLowerCase()}`); }
  }
}

// trễ (hysteresis) để cảnh báo không bật/tắt liên tục quanh ngưỡng
async function evaluate(d) {
  // Pending enrollment is not a disconnected device; suppress alerts for
  // revoked/unknown identities and for devices not yet seen in this enrollment.
  if(credentialRegistryEnabled&&!isEnrolledDevice(d._id))return;
  if((d.enrolledAt&&!d.enrollmentSeenAt)||(!d.firstSeen&&!d.lastSeen))return;
  // PC tắt là bình thường: không cảnh báo mất kết nối
  const pc = !!d.telemetry?.tasks;
  await set(d, 'offline', !pc && d.online === false, pc || d.online === true);
  const currentSample = d.online && d.sensorState === 'ok' && !!d.reportEpoch && d.reportEpoch === d.presenceEpoch
    && isFresh(d.lastTelemetryAt, Date.now(), config.OFFLINE_AFTER_SEC * 1000);
  for (const [type, max, value, gap] of [['temp_high', d.tempMax, d.telemetry?.temperature, 1], ['hum_high', d.humMax, d.telemetry?.humidity, 5]]) {
    if (max == null) await set(d, type, false, true);
    else if (currentSample && value != null) await set(d, type, value > max, value <= max - gap, value);
  }
}
export async function startAlerts() {
  await Alert.init();
  // Coalesce device updates during a slow DB/notification operation. Keep only
  // the latest bounded pending snapshot per device instead of launching
  // unbounded async alert queries from the event emitter.
  const pending=new Map();let running=false;
  async function drain(){
    if(running)return;running=true;
    try{
      while(pending.size){const [id,d]=pending.entries().next().value;pending.delete(id);
        try{await evaluate(d);}catch(e){log.error({errorType:e.name},'alert');}}
    }finally{running=false;}
  }
  bus.on('device',d=>{if(!pending.has(d._id)&&pending.size>=256)return;pending.set(d._id,d);void drain();});

}
