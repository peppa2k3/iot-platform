import { z } from 'zod';

export const idSchema = z.string().regex(/^[a-z0-9-]{3,32}$/).refine(v => v !== 'backend');
export const PC_TASK = /^(?:lock|shutdown|app:[a-z0-9-]{1,24})$/;
export const isMomentary = t => t === 'wake' || PC_TASK.test(t);
export const commandBody = z.object({ target: z.enum(['led','buzzer','relay','fan','wake','lock','shutdown']).or(z.string().regex(/^app:[a-z0-9-]{1,24}$/)), state: z.boolean() }).strict()
  .refine(v => !isMomentary(v.target) || v.state, 'Momentary commands must be explicitly enabled');
const session = z.string().uuid();
const sensor = z.enum(['ok','error','unknown']);
const version = { protocolVersion:z.literal(2), bootId:session };
const live = z.object({...version,online:z.boolean(),sensorState:sensor.optional()}).strict();
const legacyStatus = z.object({online:z.boolean()}).strict();
const outputs = Object.fromEntries(['led','buzzer','relay','fan','wake'].map(k=>[k,z.boolean().optional()]));
const measures = { temperature:z.number().finite().min(-40).max(125), humidity:z.number().finite().min(0).max(100) };
const rssi = z.number().int().min(-150).max(0).optional();
const tasks = z.array(z.string().regex(PC_TASK)).max(20);
const report = z.union([
  z.object({...version,sensorState:z.literal('unknown'),tasks}).strict(),
  z.object({...version,sensorState:z.literal('ok'),...measures,rssi,...outputs}).strict(),
  z.object({...version,sensorState:z.enum(['error','unknown']),rssi,...outputs}).strict(),
  z.object({tasks}).strict(), z.object({...measures,rssi,...outputs}).strict(),
]);
export const ackSchema=z.object({id:z.string().uuid(),bootId:session,protocolVersion:z.literal(2).optional(),ok:z.boolean(),state:z.boolean().optional(),error:z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).optional()}).strict();
const schemas={status:z.union([live,legacyStatus]),telemetry:report,ack:ackSchema};
const topicRe=/^iot\/([a-z0-9-]{3,32})\/(status|telemetry|ack)$/;
export function parsePacket(topic, buf, retain) {
  const m=topicRe.exec(topic);
  // Retained messages are snapshots, not evidence of a live connection or fresh state/ACK.
  if (!m || m[1]==='backend' || retain || buf.length>4096) return null;
  let raw; try { raw=JSON.parse(buf.toString()); } catch {return null;}
  const parsed=schemas[m[2]].safeParse(raw);
  return parsed.success ? {id:m[1],kind:m[2],data:parsed.data} : null;
}
export const hasSample = d => Number.isFinite(d.temperature) && Number.isFinite(d.humidity);
export const isFresh = (date, now, ms) => {
  const t = new Date(date ?? NaN).getTime();
  return Number.isFinite(t) && t <= now && now - t < ms;
};
export function canActuate(d, target, epoch, now, ms) {
  if (!d?.online || !isFresh(d.lastSeen,now,ms) || !epoch || d.presenceEpoch!==epoch) return 'device_offline';
  if (d.protocolVersion!==2 || !d.bootId) return 'upgrade_required';
  if (d.reportEpoch!==epoch || !isFresh(d.lastReportAt,now,ms)) return 'state_unknown';
  const t=d.telemetry;
  if (PC_TASK.test(target)) return t?.tasks?.includes(target) ? null:'unsupported';
  if (target==='wake') return !t?.tasks && t?.wake===true ? null:'unsupported';
  return !t?.tasks && typeof t?.[target]==='boolean' ? null:'unsupported';
}
export function publicDevice(row, epoch, now, ms) {
  const {presenceEpoch,reportEpoch,...out}=row;
  out.online=!!out.online && !!epoch && presenceEpoch===epoch && isFresh(out.lastSeen,now,ms);
  out.controlReady=out.online && out.protocolVersion===2 && reportEpoch===epoch && isFresh(out.lastReportAt,now,ms);
  out.sensorReady=out.online && reportEpoch===epoch && out.sensorState==='ok' && hasSample(out.telemetry??{}) && isFresh(out.lastTelemetryAt,now,ms);
  return out;
}
