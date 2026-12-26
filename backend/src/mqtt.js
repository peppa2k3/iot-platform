import { randomUUID } from 'node:crypto';
import mqtt from 'mqtt';
import { config, realDeviceIds } from './config.js';
import { log, bus } from './core.js';
import { Device, Telemetry } from './db.js';
import { handleAck, interruptOldSession, startRetry } from './commands.js';
import { hasSample, parsePacket, allowReport } from './protocol.js';
import { credentialRegistryEnabled, isEnrolledDevice } from './provisioner.js';

async function handleStatus(id,data,epoch,at) {
  const v=data.protocolVersion??1;
  if(!data.online) {
    // Only a live last-will matching the current connection may mark a device down.
    const d=await Device.findOneAndUpdate({_id:id,presenceEpoch:epoch,...(v===2?{bootId:data.bootId}:{protocolVersion:{$ne:2}})},
      {$set:{online:false}},{returnDocument:'after'}).lean();
    if(d)bus.emit('device',d);
    return;
  }
  const before=await Device.findById(id).lean();
  if(before?.protocolVersion===2 && v===1) return;
  if(v===2 && before?.blockedBootId===data.bootId)return;
  const changed=!before || !before.online || before.presenceEpoch!==epoch || before.bootId!==data.bootId;
  const set={online:true,lastSeen:at,firstSeen:before?.firstSeen??before?.lastSeen??at,
    enrollmentSeenAt:before?.enrollmentSeenAt??at,presenceEpoch:epoch,protocolVersion:v,
    ...(v===2?{bootId:data.bootId,sensorState:data.sensorState??'unknown'}:{})};
  if(changed) Object.assign(set,{telemetry:{},lastReportAt:null,reportEpoch:null,lastTelemetryAt:null});
  const d=await Device.findOneAndUpdate({_id:id,...(v===2?{blockedBootId:{$ne:data.bootId}}:{})},
    {$set:set},{returnDocument:'after',upsert:!before}).lean();
  if(!d)return;
  if(v===2 && changed) await interruptOldSession(id,data.bootId);
  bus.emit('device',d);
}
async function handleReport(id,data,epoch,at) {
  const {protocolVersion=1,bootId,sensorState,...telemetry}=data, sample=hasSample(data);
  let d;
  const set={telemetry,online:true,presenceEpoch:epoch,reportEpoch:epoch,lastReportAt:at,lastSeen:at,
    sensorState:sensorState??(sample?'ok':'unknown'),...(sample||data.tasks?{lastTelemetryAt:at}:{})};
  if(protocolVersion===2) {
    d=await Device.findOneAndUpdate({_id:id,bootId,online:true,presenceEpoch:epoch,protocolVersion:2},{$set:set},{returnDocument:'after'}).lean();
  } else {
    // Older devices remain visible, but can never downgrade or control an enrolled v2 device.
    const before=await Device.findById(id).select('protocolVersion').lean();
    if(before?.protocolVersion===2 || credentialRegistryEnabled)return;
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
    if(previous) markOffline({presenceEpoch:previous}).catch(e=>log.error({errorType:e.name},'presence reset'));
  });
  client.on('error',e=>log.warn({errorType:e.name},'mqtt unavailable'));
  // MQTT.js's receive hook supplies backpressure. Process in broker order, not
  // one unbounded DB promise per packet (an earlier heartbeat must not win a reconnect).
  client.handleMessage=(packet,done)=>{
    const epoch=client.presenceEpoch;
    const msg=epoch && parsePacket(packet.topic.toString(),packet.payload,packet.retain);
    if(!msg){done();return;}
    const {id,kind,data}=msg,at=new Date();
    if(credentialRegistryEnabled && (!isEnrolledDevice(id) || (kind!=='ack' && data.protocolVersion!==2))){done();return;}
    if(config.REAL_DEPLOYMENT){
      if(!credentialRegistryEnabled && realDeviceIds.size&&!realDeviceIds.has(id)){done();return;}
      if(!allowReport(lastByKind,id,kind,data,Date.now())){done();return;}
    }
    const op=kind==='ack'?handleAck(id,data,epoch):kind==='status'?handleStatus(id,data,epoch,at):handleReport(id,data,epoch,at);
    op.catch(e=>log.error({errorType:e.name,kind},'MQTT storage failed')).finally(done);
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
