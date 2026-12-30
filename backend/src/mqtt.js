import { randomUUID } from 'node:crypto';
import { acceptsReport } from './profiles.js';
import { isDeepStrictEqual } from 'node:util';
import mqtt from 'mqtt';
import { config, realDeviceIds } from './config.js';
import { log, bus } from './core.js';
import { Device, Telemetry } from './db.js';
import { invalidateDeviceCommands,handleAck, interruptOldSession, startRetry } from './commands.js';
import { hasSample, parsePacket, allowReport } from './protocol.js';
import { credentialRegistryEnabled, isEnrolledDevice } from './provisioner.js';

async function handleStatus(id,data,epoch,at) {
  const v=data.protocolVersion??1;
  if(!data.online) {
    const d=await Device.findOneAndUpdate({_id:id,presenceEpoch:epoch,protocolVersion:v,
      ...(v>=2?{bootId:data.bootId}:{})},{$set:{online:false}},{returnDocument:'after'}).lean();
    if(d)bus.emit('device',d);
    return;
  }
  const before=await Device.findById(id).lean();
  if(before?.protocolVersion>v || (v>=2 && before?.blockedBootId===data.bootId))return;
  if(v===3&&before?.retiredBootIds?.includes(data.bootId))return;
  const newSession=before?.bootId!==data.bootId;
  // A session describes one immutable firmware. Changing it requires a new bootId.
  if(v===3&&!newSession&&!isDeepStrictEqual(before?.manifest,data.manifest)){
    const invalid=await Device.findOneAndUpdate({_id:id,bootId:data.bootId,protocolVersion:3},
      {$set:{online:false,manifest:null,telemetry:{},reportEpoch:null,lastReportAt:null}},
      {returnDocument:'after'}).lean();
    if(invalid){bus.emit('device',invalid);await invalidateDeviceCommands(id,'manifest_changed');}
    return;
  }
  const changed=!before?.online || before.presenceEpoch!==epoch || newSession;
  const set={online:true,lastSeen:at,firstSeen:before?.firstSeen??before?.lastSeen??at,
    enrollmentSeenAt:before?.enrollmentSeenAt??at,presenceEpoch:epoch,protocolVersion:v,
    ...(v>=2?{bootId:data.bootId}:{}),
    ...(v===2?{sensorState:data.sensorState??'unknown'}:{}),
    ...(v===3?{manifest:data.manifest}:{})};
  if(v===3&&newSession&&before?.bootId){
    set.retiredBootIds=[...(before.retiredBootIds??[]),before.bootId].slice(-8);
  }
  if(changed){
    Object.assign(set,{telemetry:{},lastReportAt:null,reportEpoch:null,lastTelemetryAt:null});
    if(v===3)set.sensorState='unknown';
  }
  // Do not revive a session after credential reset while a read is in flight.
  const filter={_id:id,...(before?{bootId:before.bootId??null,enrolledAt:before.enrolledAt??null,
    policyRevision:before.policyRevision??null}:{protocolVersion:null}),
    ...(v>=2?{blockedBootId:{$ne:data.bootId}}:{})};
  const d=await Device.findOneAndUpdate(filter,{$set:set},{returnDocument:'after',upsert:!before}).lean();
  if(!d)return;
  if(v>=2 && changed) await interruptOldSession(id,data.bootId);
  bus.emit('device',d);
}
async function handleReport(id,data,epoch,at) {
  const {protocolVersion=1,bootId,sensorState,...telemetry}=data, sample=hasSample(data);
  let d;
  const set={telemetry,online:true,presenceEpoch:epoch,reportEpoch:epoch,lastReportAt:at,lastSeen:at,
    sensorState:sensorState??(sample?'ok':'unknown'),...(sample||data.tasks?{lastTelemetryAt:at}:{})};
  if(protocolVersion===3) {
    const session={_id:id,bootId,online:true,presenceEpoch:epoch,protocolVersion:3};
    const current=await Device.findOne(session).lean();
    if(!current || !acceptsReport(current,data))return;
    d=await Device.findOneAndUpdate({...session,policyRevision:current.policyRevision??null},
      {$set:set},{returnDocument:'after'}).lean();
  } else if(protocolVersion===2) {
    d=await Device.findOneAndUpdate({_id:id,bootId,online:true,presenceEpoch:epoch,protocolVersion:2,
      ...(Object.keys(telemetry).some(k=>k!=='rssi')?{binding:null}:{})},{$set:set},{returnDocument:'after'}).lean();
  } else {
    // Older devices remain visible, but can never downgrade or control an enrolled v2 device.
    const before=await Device.findById(id).select('protocolVersion').lean();
    if(before?.protocolVersion>=2 || credentialRegistryEnabled)return;
    d=await Device.findByIdAndUpdate(id,{$set:{...set,protocolVersion:1}},{returnDocument:'after',upsert:true}).lean();
  }
  if(!d)return;
  if(sample) {
    const row=await Telemetry.create({deviceId:id,ts:at,temperature:data.temperature,humidity:data.humidity,rssi:data.rssi});
    bus.emit('telemetry',row.toObject());
  }
  bus.emit('device',d);
}
async function markOffline(filter) {
  // Batches keep a catch-up sweep from allocating the full fleet on startup.
  for (const d of await Device.find({...filter,online:true}).select('_id').limit(256).lean()){
    const u=await Device.findOneAndUpdate({_id:d._id,...filter,online:true},{online:false},{returnDocument:'after'}).lean();
    if(u)bus.emit('device',u);
  }
}
export function startMqtt() {
  const client=mqtt.connect(config.MQTT_URL,{username:'backend',password:config.MQTT_PASSWORD,clean:true,
    reconnectPeriod:3000,connectTimeout:10000,queueQoSZero:false,resubscribe:false});
  client.presenceEpoch=null;
  let connection=null;
  const writes=new Set();
  function track(write) {
    writes.add(write);
    write.finally(()=>writes.delete(write));
  }
  client.drainPresence=()=>Promise.allSettled([...writes]);
  const lastByKind=new Map();
  client.on('connect',()=>{
    const epoch=connection=randomUUID();
    lastByKind.clear();
    client.subscribe(['iot/+/telemetry','iot/+/status','iot/+/ack'],{qos:1},(e,grants)=>{
      if(connection!==epoch || !client.connected)return;
      if(e || grants?.length!==3 || grants.some(g=>g.qos>2)){
        log.error('MQTT subscription not granted; controls remain disabled');return;
      }
      client.presenceEpoch=epoch;
    });
  });
  client.on('close',()=>{
    const previous=client.presenceEpoch;
    connection=null; client.presenceEpoch=null;
    if(previous)track(markOffline({presenceEpoch:previous}).catch(e=>log.error({errorType:e.name},'presence reset')));
  });
  client.on('error',e=>log.warn({errorType:e.name},'mqtt unavailable'));
  // MQTT.js's receive hook supplies backpressure. Process in broker order, not
  // one unbounded DB promise per packet (an earlier heartbeat must not win a reconnect).
  client.handleMessage=(packet,done)=>{
    const epoch=client.presenceEpoch;
    const msg=epoch && parsePacket(packet.topic.toString(),packet.payload,packet.retain);
    if(!msg){done();return;}
    const {id,kind,data}=msg,at=new Date();
    if(credentialRegistryEnabled && (!isEnrolledDevice(id) || (kind!=='ack' && ![2,3].includes(data.protocolVersion)))){done();return;}
    if(config.REAL_DEPLOYMENT&&!credentialRegistryEnabled&&realDeviceIds.size&&!realDeviceIds.has(id)){done();return;}
    if((config.REAL_DEPLOYMENT||data.protocolVersion===3)&&!allowReport(lastByKind,id,kind,data,Date.now())){done();return;}
    const op=kind==='ack'?handleAck(id,data,epoch):kind==='status'?handleStatus(id,data,epoch,at):handleReport(id,data,epoch,at);
    track(op.catch(e=>log.error({errorType:e.name,kind},'MQTT storage failed')).finally(done));
  };
  let busy=false;
  const offline=setInterval(async()=>{
    if(busy)return;busy=true;
    try{await markOffline({$or:[{lastSeen:null},{lastSeen:{$lte:new Date(Date.now()-config.OFFLINE_AFTER_SEC*1000)}}]});}
    catch(e){log.error({errorType:e.name},'offline sweep');}finally{busy=false;}
  },3000);
  offline.unref();
  const stopRetry=startRetry(client);
  client.once('end',()=>{clearInterval(offline);stopRetry();});
  return client;
}
