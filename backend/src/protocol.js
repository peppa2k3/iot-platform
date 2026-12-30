import { status3,telemetry3,ack3,actionBody,describe,actionable } from './profiles.js';
import { z } from 'zod';

export const idSchema = z.string().regex(/^[a-z0-9-]{3,32}$/).refine(v => v !== 'backend');
export const PC_TASK = /^(?:lock|shutdown|app:[a-z0-9-]{1,24})$/;
export const isMomentary = t => t === 'wake' || PC_TASK.test(t);
const command2 = z.object({ target: z.enum(['led','buzzer','relay','fan','wake','lock','shutdown']).or(z.string().regex(/^app:[a-z0-9-]{1,24}$/)), state: z.boolean() }).strict()
  .refine(v => !isMomentary(v.target) || v.state, 'Momentary commands must be explicitly enabled');
export const commandBody=z.union([command2,actionBody]);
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
const schemas3={status:status3,telemetry:telemetry3,ack:ack3};
const topicRe=/^iot\/([a-z0-9-]{3,32})\/(status|telemetry|ack)$/;
export function parsePacket(topic, buf, retain) {
  const m=topicRe.exec(topic);
  // Retained messages are snapshots, not evidence of a live connection or fresh state/ACK.
  if (!m || ['backend','iot-provisioner'].includes(m[1]) || retain || buf.length>4096) return null;
  let raw; try { raw=JSON.parse(buf.toString()); } catch {return null;}
  const parsed=(raw?.protocolVersion===3?schemas3:schemas)[m[2]].safeParse(raw);
  return parsed.success ? {id:m[1],kind:m[2],data:parsed.data} : null;
}
export const hasSample = d => Number.isFinite(d.temperature) && Number.isFinite(d.humidity);
export const isFresh = (date, now, ms) => {
  const t = new Date(date ?? NaN).getTime();
  return Number.isFinite(t) && t <= now && now - t < ms;
};
export function canActuate(d, target, epoch, now, ms) {
  if (!d?.online || !isFresh(d.lastSeen,now,ms) || !epoch || d.presenceEpoch!==epoch) return 'device_offline';
  if (![2,3].includes(d.protocolVersion) || !d.bootId) return 'upgrade_required';
  if (d.reportEpoch!==epoch || !isFresh(d.lastReportAt,now,ms)) return 'state_unknown';
  if(d.protocolVersion===3)return actionable(d,target)?null:'unsupported';
  if(d.binding)return 'upgrade_required';
  const t=d.telemetry;
  if (PC_TASK.test(target)) return t?.tasks?.includes(target) ? null:'unsupported';
  if (target==='wake') return !t?.tasks && t?.wake===true ? null:'unsupported';
  return !t?.tasks && typeof t?.[target]==='boolean' ? null:'unsupported';
}
export function publicDevice(d, epoch, now, ms) {
  const {presenceEpoch,reportEpoch,blockedBootId,retiredBootIds,policyRevision,...out}=d;
  out.online=!!out.online && !!epoch && presenceEpoch===epoch && isFresh(out.lastSeen,now,ms);
  Object.assign(out,describe(d));
  out.reportReady=out.online && reportEpoch===epoch && isFresh(out.lastReportAt,now,ms);
  out.availableActions=out.reportReady?out.actions.filter(a=>actionable(d,a)):[];
  out.controlReady=out.reportReady && (out.protocolVersion===3?out.availableActions.length>0:
    out.protocolVersion===2&&!d.binding);
  out.firstSeen=out.firstSeen??out.lastSeen??null;
  out.location=out.location??out.room??'';
  out.group=out.group??'';
  out.commissioned=out.commissioned===true;
  out.lifecycle=out.enrolledAt&&!out.enrollmentSeenAt?'pending':out.online?'online':out.firstSeen?'offline':'pending';
  if(out.lifecycle==='pending'){out.online=false;out.controlReady=false;out.reportReady=false;out.availableActions=[];}
  out.sensorReady=out.online && reportEpoch===epoch && out.sensorState==='ok' && hasSample(out.telemetry??{}) && isFresh(out.lastTelemetryAt,now,ms);
  return out;
}

// Rate-limit repeated same-session reports without losing the first authenticated
// observation of a new boot/session or an explicit online/offline transition.
export function allowReport(entries,id,kind,data,now,intervalMs=1000,limit=1024) {
  const key=id+':'+kind, previous=entries.get(key);
  // ACKs may legitimately arrive in bursts (different outputs, retries).
  // Bound them independently from heartbeat/telemetry to avoid serial DB
  // work starvation by an enrolled but malfunctioning client.
  if(kind==='ack'){
    const sameWindow=previous&&now-previous.window<intervalMs;
    const count=sameWindow?previous.count+1:1;
    if(count>16)return false;
    if(!entries.has(key)&&entries.size>=limit)entries.delete(entries.keys().next().value);
    entries.set(key,{window:sameWindow?previous.window:now,count});
    return true;
  }
  const bootId=data.bootId??null, online=kind==='status'?data.online:null;
  if(previous && previous.bootId===bootId && previous.online===online && now-previous.at<intervalMs)return false;
  // A finite transition budget per kind/identity also bounds a misbehaving device
  // that churns UUIDs or repeatedly publishes online/offline edges.
  const sameWindow=previous&&now-previous.window<intervalMs;
  const count=sameWindow?previous.count+1:1;
  if(count>8)return false;
  if(!entries.has(key)&&entries.size>=limit)entries.delete(entries.keys().next().value);
  entries.set(key,{at:now,bootId,online,window:sameWindow?previous.window:now,count});
  return true;
}
