import { z } from 'zod';
import { Device } from './db.js';
import { idSchema } from './protocol.js';
import { bus } from './core.js';
import { recordAudit } from './audit.js';

export const deviceLabelSchema = z.string().trim().max(60).refine(s=>!/[\u0000-\u001f\u007f]/.test(s), 'No control characters');
export const metadataSchema = z.object({
  name: deviceLabelSchema.refine(s=>s.length>0, 'Name required'),
  location: deviceLabelSchema, group: deviceLabelSchema, commissioned: z.boolean(),
}).partial().strict().refine(v=>Object.keys(v).length>0, 'At least one metadata field required');

const fail = (status,code) => Object.assign(new Error(code), {status,code});

// Creates a pending device only from the authoritative registry, never from a
// dashboard form. Repeated materialization is non-destructive.
export async function ensureEnrolledDevice(rawId) {
  const id=idSchema.parse(rawId);
  return Device.findOneAndUpdate({_id:id},{$setOnInsert:{enrolledAt:new Date(),online:false,commissioned:false}},
    {upsert:true,returnDocument:'after',setDefaultsOnInsert:true}).lean();
}

// On credential mutation, retain metadata and history but invalidate live
// state. A delayed packet from the prior known connection must not revive it.
export async function resetDevicePresence(rawId) {
  const id=idSchema.parse(rawId);
  await ensureEnrolledDevice(id);
  const d=await Device.findOneAndUpdate({_id:id},[
    {$set:{blockedBootId:{$ifNull:['$bootId','$blockedBootId']},enrolledAt:new Date(),enrollmentSeenAt:null,
      online:false,commissioned:false,manifest:null,bootId:null,presenceEpoch:null,reportEpoch:null,lastReportAt:null,
      lastTelemetryAt:null,sensorState:'unknown',telemetry:{}}},
  ],{returnDocument:'after',updatePipeline:true}).lean();
  if(d)bus.emit('device',d);
  return d;
}

export async function updateDeviceMetadata(rawId,body,user) {
  const id=idSchema.parse(rawId), patch=metadataSchema.parse(body);
  const set={...patch,...('location' in patch?{room:patch.location}:{})};
  // Commissioning is metadata, not permission to actuate. Require an actual
  // prior observation in the currently enrolled generation.
  const seen=patch.commissioned===true?{$or:[{enrollmentSeenAt:{$type:'date'}},
    {enrolledAt:null,lastSeen:{$type:'date'}}]}:{};
  const d=await Device.findOneAndUpdate({_id:id,...seen},{$set:set},{returnDocument:'after',runValidators:true}).lean();
  if(!d){
    if(await Device.exists({_id:id}))throw fail(409,'device_not_seen');
    throw fail(404,'device_not_found');
  }
  await recordAudit('device.metadata',user,id);
  bus.emit('device',d);
  return d;
}
