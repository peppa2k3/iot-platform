import express from 'express';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { randomUUID, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { config } from './config.js';
import { Device } from './db.js';
import { bindingSchema,catalog } from './profiles.js';
import { bus } from './core.js';
import { publicDevice } from './protocol.js';
import { ensureEnrolledDevice, resetDevicePresence, updateDeviceMetadata } from './device-management.js';
import { invalidateDeviceCommands } from './commands.js';
import { registryLimit,credentialRegistryEnabled, managedId, registryReady, registryDevices, enrollmentFor, mutateCredential } from './provisioner.js';
import { recordAudit } from './audit.js';

const wrap = fn => (req,res,next)=>fn(req,res,next).catch(next);
const fail = (status,code)=>Object.assign(new Error(code),{status,code});
const registration=z.object({deviceId:managedId,binding:bindingSchema.optional(),name:z.string().trim().max(60).optional(),location:z.string().max(60).optional(),group:z.string().max(60).optional()}).strict()
  .refine(x=>[x.name,x.location,x.group].every(v=>v===undefined||!/[\u0000-\u001f\u007f]/.test(v)));
let windowAt=0,budget=0;
function credentialBudget(req,res,next){
  const now=Date.now();
  if(now-windowAt>=60000){windowAt=now;budget=0;}
  if(budget>=12)return res.status(429).json({error:'too_many_attempts'});
  budget++;next();
}
async function certificate(){
  if(!config.IOT_CA_PATH)throw fail(503,'ca_unavailable');
  let fd;
  try{
    fd=await open(config.IOT_CA_PATH,constants.O_RDONLY|constants.O_NOFOLLOW);
    const st=await fd.stat();
    if(!st.isFile()||st.size<100||st.size>65536)throw new Error('Invalid CA');
    const bytes=Buffer.alloc(st.size);
    const {bytesRead}=await fd.read(bytes,0,bytes.length,0);
    if(bytesRead!==st.size)throw new Error('Changed CA');
    const pem=bytes.toString('ascii');
    if(!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(pem))throw new Error('Invalid PEM');
    const cert=new X509Certificate(bytes);
    if(!cert.ca)throw new Error('Not CA');
    return {bytes,fingerprint:cert.fingerprint256};
  }catch{throw fail(503,'ca_unavailable');}
  finally{await fd?.close();}
}
export function ownerRoutes(mqtt){
  const r=express.Router();
  const view=(d,enrollment=enrollmentFor(d._id))=>{
    const out={...publicDevice(d,mqtt.presenceEpoch,Date.now(),config.OFFLINE_AFTER_SEC*1000),deviceId:d._id,enrollment};
    if(credentialRegistryEnabled&&enrollment!=='active'){
      out.online=false;out.controlReady=false;out.sensorReady=false;out.reportReady=false;out.availableActions=[];
    }

    return out;
  };
  r.get('/devices',wrap(async(_q,res)=>{
    // Materialize only authoritative entries; historical rows remain visible
    // to the owner without becoming eligible for a connection or command.
    const registered=registryDevices();
    // Include every authoritative identity even if earlier releases left a
    // large set of unrelated historical device rows.
    const ids=registered.map(d=>d.id);
    const rows=await Device.find({_id:{$in:ids}}).sort('_id').lean();
    const seen=new Set(rows.map(d=>d._id));
    for(const id of ids)if(!seen.has(id))rows.push(await ensureEnrolledDevice(id));
    rows.push(...await Device.find({_id:{$nin:ids}}).sort('_id').limit(256-rows.length).lean());
    res.json({devices:rows.map(d=>view(d)),managementAvailable:registryReady()});
  }));
  r.get('/onboarding',wrap(async(_q,res)=>{
    let caFingerprint=null;
    try{caFingerprint=(await certificate()).fingerprint;}catch{}
    res.json({host:config.REAL_DEPLOYMENT?'iot.techreview.io.vn':config.IOT_PUBLIC_MQTT_HOST??null,
      port:config.REAL_DEPLOYMENT?8883:config.IOT_PUBLIC_MQTT_PORT,maxDevices:registryLimit,
      caFingerprint,caDownloadUrl:caFingerprint?'/api/owner/ca':null,profiles:catalog,protocolVersion:3,managementAvailable:registryReady()});
  }));
  r.get('/ca',wrap(async(_q,res)=>{
    const ca=await certificate();
    res.set({'Content-Type':'application/x-pem-file','Content-Disposition':'attachment; filename="iot-ca.crt"',
      'Cache-Control':'no-store'}).send(ca.bytes);
  }));
  // Binding is owner policy, never writable via ordinary metadata or MQTT.
  async function bind(id,binding,actor) {
    const d=await Device.findOneAndUpdate({_id:id},{$set:{
      ...(binding.profile==='environment.v1'?{}:{tempMax:null,humMax:null}),
      binding,policyRevision:randomUUID(),telemetry:{},reportEpoch:null,lastReportAt:null,
      lastTelemetryAt:null,sensorState:'unknown',commissioned:false,
    }},{returnDocument:'after'}).lean();
    if(!d)throw fail(404,'device_not_found');
    await invalidateDeviceCommands(id,'policy_changed');
    await recordAudit('device.profile',actor,id,{target:binding.profile});
    bus.emit('device',d);
    return d;
  }
  r.patch('/devices/:id/profile',credentialBudget,wrap(async(req,res)=>{
    const id=managedId.parse(req.params.id), binding=bindingSchema.parse(req.body);
    if(credentialRegistryEnabled){
      if(!registryReady())throw fail(503,'credential_registry_unavailable');
      if(enrollmentFor(id)!=='active')throw fail(404,'device_not_found');
      await ensureEnrolledDevice(id);
    } else if(config.REAL_DEPLOYMENT&&!config.DEVICE_IDS.split(',').includes(id))throw fail(404,'device_not_found');
    res.json({device:view(await bind(id,binding,req.user.username))});
  }));
  const mutate=async(req,res,op,id,metadata={},binding)=>{
    let updated;
    const reset=async()=>{
      updated=await resetDevicePresence(id);
      await invalidateDeviceCommands(id);
    };
    let result;
    try{
      result=await mutateCredential(op,id,{
        // For an existing identity, invalidate live state before any request
        // that may have changed the broker even if its response is lost.
        before:async()=>{if(op!=='add')await reset();},
        after:async()=>{
          if(op==='add')await reset();
          if(binding)updated=await bind(id,binding,req.user.username);
          if(Object.keys(metadata).length)updated=await updateDeviceMetadata(id,metadata,req.user.username);
          await recordAudit('device.credential.'+op,req.user.username,id);
        }
      });
    }catch(error){
      if(updated||!error.status||error.status===503)await recordAudit('device.credential.unconfirmed',req.user.username,id);
      throw error;
    }
    // Never persist or log the issued password. Retry is a new explicitly
    // authorized rotation, never an automatic replay of an ambiguous write.
    res.status(op==='add'?201:200).json({device:view(updated,result.device.enabled?'active':'revoked'),
      ...(op==='revoke'?{}:{credentials:{username:id,password:result.password}})});
  };
  r.post('/devices',credentialBudget,wrap(async(req,res)=>{
    const {deviceId,name,location,group,binding}=registration.parse(req.body);
    const metadata={...(name?{name}:{}),...(location!==undefined?{location}:{}),...(group!==undefined?{group}:{})};
    await mutate(req,res,'add',deviceId,metadata,binding);
  }));
  r.patch('/devices/:id',wrap(async(req,res)=>{
    const id=managedId.parse(req.params.id);
    if(!registryReady())throw fail(503,'credential_registry_unavailable');
    if(enrollmentFor(id)==='unmanaged')throw fail(404,'device_not_found');
    await ensureEnrolledDevice(id);
    if(req.body?.commissioned===true&&!registryDevices().some(d=>d.id===id&&d.enabled))throw fail(409,'device_not_seen');
    res.json({device:view(await updateDeviceMetadata(id,req.body,req.user.username))});
  }));
  for(const op of ['rotate','revoke'])r.post('/devices/:id/'+op,credentialBudget,wrap(async(req,res)=>{
    z.object({}).strict().parse(req.body);
    await mutate(req,res,op,managedId.parse(req.params.id));
  }));
  return r;
}
