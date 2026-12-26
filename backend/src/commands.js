import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { log, bus } from './core.js';
import { Device } from './db.js';
import { recordAudit } from './audit.js';
import { config } from './config.js';
import { credentialRegistryEnabled, isEnrolledDevice } from './provisioner.js';
import { canActuate, isMomentary } from './protocol.js';
export { PC_TASK, commandBody, ackSchema } from './protocol.js';

export const ACK_TIMEOUT_MS=4000, MAX_ATTEMPTS=3, COMMAND_TTL_MS=15000;
const schema=new mongoose.Schema({
  _id:String,deviceId:String,bootId:String,brokerEpoch:String,target:String,state:Boolean,user:String,
  status:{type:String,default:'pending'},attempts:{type:Number,default:0},error:String,
  createdAt:{type:Date,default:Date.now},sentAt:Date,doneAt:Date,expiresAt:Date,
},{versionKey:false});
schema.index({deviceId:1,createdAt:-1});
schema.index({deviceId:1,target:1},{unique:true,partialFilterExpression:{status:'pending'}});
schema.index({status:1,expiresAt:1});
schema.index({createdAt:1},{expireAfterSeconds:config.RETENTION_DAYS*86400});
export const Command=mongoose.model('Command',schema);
export const httpError=(status,code)=>Object.assign(new Error(code),{status,code});
export function publicCommand(c) { const {brokerEpoch, ...out}=c; return out; }
export function envelope(c) {
  return {protocolVersion:2, id:c._id, bootId:c.bootId, target:c.target, state:c.state,
    issuedAt:new Date(c.createdAt).toISOString(),expiresAt:new Date(c.expiresAt).toISOString()};
}
function publish(client,c) {
  if ((credentialRegistryEnabled&&!isEnrolledDevice(c.deviceId)) || !client.connected || client.presenceEpoch!==c.brokerEpoch || Date.now()>=+new Date(c.expiresAt)) return;
  client.publish(`iot/${c.deviceId}/cmd`,JSON.stringify(envelope(c)),{qos:1,retain:false},err=>{
    if (err) log.warn({id:c._id,errorType:err.name},'command publish not confirmed');
  });
}
function signal(c) { bus.emit('command',publicCommand(c)); }
async function terminal(filter,status,error) {
  const c=await Command.findOneAndUpdate({...filter,status:'pending'},{$set:{status,doneAt:new Date(),...(error?{error}:{})}},{returnDocument:'after'}).lean();
  if(c){
    await recordAudit('command.'+status,c.user,c.deviceId,{commandId:c._id,target:c.target});
    signal(c);
  }
  return c;
}
export async function sendCommand(client,deviceId,body,user) {
  if(credentialRegistryEnabled&&!isEnrolledDevice(deviceId)) throw httpError(404,'device_not_found');
  const epoch=client.presenceEpoch;
  if (!client.connected || !epoch) throw httpError(503,'mqtt_unavailable');
  const device=await Device.findById(deviceId).lean();
  if (!device) throw httpError(404,'device_not_found');
  const now=Date.now(), reason=canActuate(device,body.target,epoch,now,config.OFFLINE_AFTER_SEC*1000);
  if(reason) throw httpError(409,reason);
  const createdAt=new Date(now);
  let c;
  try { c=(await Command.create({_id:randomUUID(),deviceId,user,...body,bootId:device.bootId,brokerEpoch:epoch,
    createdAt,sentAt:createdAt,expiresAt:new Date(now+COMMAND_TTL_MS),attempts:1})).toObject(); }
  catch(e){throw e.code===11000 ? httpError(409,'command_pending'):e;}
  await recordAudit('command.accept',user,deviceId,{commandId:c._id,target:c.target});
  // A reconnect after this read still cannot act on the old session: the recipient validates the nonce and deadline.
  const valid=await Device.exists({_id:deviceId,bootId:c.bootId,presenceEpoch:epoch,reportEpoch:epoch,online:true});
  if (valid) publish(client,c);
  signal(c);
  return publicCommand(c);
}

export function ackOutcome(c,ack) {
  if (!ack.ok) return {status:ack.error==='outcome_unknown'?'interrupted':'failed',error:ack.error??'rejected'};
  if (!isMomentary(c.target) && ack.state!==c.state) return {status:'failed',error:'state_mismatch'};
  return {status:'acked'};
}
export async function handleAck(id,ack,epoch) {
  if(credentialRegistryEnabled&&!isEnrolledDevice(id))return;
  const now=new Date();
  const filter={_id:ack.id,deviceId:id,bootId:ack.bootId,brokerEpoch:epoch,expiresAt:{$gt:now},status:'pending'};
  const c=await Command.findOne(filter).lean();
  if(!c || !(await Device.exists({_id:id,bootId:ack.bootId,presenceEpoch:epoch,online:true}))) return;
  // A digital output is confirmed only by an explicit matching state; no optimistic telemetry mutation.
  const outcome=ackOutcome(c,ack);
  await terminal({...filter,expiresAt:{$gt:new Date()}},outcome.status,outcome.error);
}

export function nextStep(c,now,connected,epoch) {
  if(!c.expiresAt || !c.bootId || !c.brokerEpoch) return 'interrupted';
  if(now>=+new Date(c.expiresAt)) return c.attempts>=(isMomentary(c.target)?1:MAX_ATTEMPTS)?'timeout':'expired';
  // Leave the target locked until expiry. On backend reconnect an earlier publish may still be in flight.
  if(!connected || epoch!==c.brokerEpoch || isMomentary(c.target) || c.attempts>=MAX_ATTEMPTS ||
    now-+new Date(c.sentAt)<ACK_TIMEOUT_MS) return 'wait';
  return 'retry';
}
export async function retryTick(client) {
  const cutoff=new Date(Date.now()-ACK_TIMEOUT_MS);
  const pending=await Command.find({status:'pending',$or:[{expiresAt:null},{expiresAt:{$lte:new Date()}},
    {sentAt:{$lte:cutoff}}]}).sort({expiresAt:1}).limit(256).lean();
  for(const c of pending) {
    const where={_id:c._id,attempts:c.attempts};
    // Stale registry is indistinguishable from revocation here. Never retry
    // until source of truth is refreshed; TTL still expires pending rows.
    const action=nextStep(c,Date.now(),client.connected,client.presenceEpoch);
    if(action==='interrupted'||action==='expired'||action==='timeout'){await terminal(where,action);continue;}
    if(action!=='retry' || (credentialRegistryEnabled&&!isEnrolledDevice(c.deviceId))) continue;
    const d=await Device.findById(c.deviceId).lean();
    if(d?.bootId && d.bootId!==c.bootId){await terminal(where,'interrupted','session_changed');continue;}
    if(canActuate(d,c.target,client.presenceEpoch,Date.now(),config.OFFLINE_AFTER_SEC*1000)) continue;
    const u=await Command.findOneAndUpdate({...where,status:'pending',sentAt:c.sentAt,expiresAt:{$gt:new Date()}},
      {$set:{sentAt:new Date()},$inc:{attempts:1}},{returnDocument:'after'}).lean();
    if(u){signal(u);publish(client,u);}
  }
}
// All superseded commands still match their original session. Late ACKs cannot revive them.
export async function interruptOldSession(deviceId,bootId) {
  const old=await Command.find({deviceId,status:'pending',bootId:{$ne:bootId}}).select('_id').lean();
  for(const c of old) await terminal({_id:c._id},'interrupted','session_changed');
}
export async function invalidateDeviceCommands(deviceId) {
  for(const c of await Command.find({deviceId,status:'pending'}).select('_id').lean())
    await terminal({_id:c._id},'interrupted','credential_changed');
}
export function startRetry(client) {
  let busy=false;
  const timer=setInterval(async()=>{
    if(busy)return; busy=true;
    try{await retryTick(client);}catch(e){log.error({errorType:e.name},'command sweep');}finally{busy=false;}
  },1000);
  timer.unref(); return ()=>clearInterval(timer);
}
