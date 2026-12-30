// The API can request only typed device credential operations. The separate
// nonroot provisioner holds the broker-management secret; the API never sees it.
import { z } from 'zod';
import { config } from './config.js';
import { bus,log } from './core.js';

export const credentialRegistryEnabled=!!config.IOT_PROVISION_URL;
export const managedId=z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/).refine(id=>!['backend','iot-provisioner'].includes(id));
const record=z.object({id:managedId,enabled:z.boolean()}).strict();
const inventory=z.object({
  maxDevices:z.number().int().min(1).max(64).default(16),
  devices:z.array(record).max(64).refine(v=>new Set(v.map(x=>x.id)).size===v.length),
}).strict().refine(v=>v.devices.length<=v.maxDevices);
export let registryLimit=16;
const oneTimePassword=z.string().regex(/^[a-f0-9]{64}$/);
const credentialResult=z.object({device:record,password:oneTimePassword}).strict();
const revokeResult=z.object({device:record}).strict();
const boundedError=(status,code)=>Object.assign(new Error(code),{status,code});
const unavailable=()=>boundedError(503,'credential_registry_unavailable');
const FRESH_MS=18000, POLL_MS=5000;
let snapshot=new Map(), readAt=0, generation=0, reading=null, mutating=false, interval;
let lastReady=false;
export function registryReady(now=Date.now()){
  return credentialRegistryEnabled&&!mutating&&readAt!==0&&now-readAt<FRESH_MS;
}
export function isEnrolledDevice(id){return registryReady()&&snapshot.get(id)?.enabled===true;}
export function registryDevices(){return registryReady()?[...snapshot.values()].map(x=>({...x})):[];}
export function enrollmentFor(id){
  if(!registryReady())return 'unmanaged';
  const r=snapshot.get(id);
  return r?(r.enabled?'active':'revoked'):'unmanaged';
}
function emitRegistry(){bus.emit('registry');}
function invalidate(){
  generation++;
  const changed=lastReady;
  readAt=0;lastReady=false;
  if(changed)emitRegistry();
}
async function jsonBounded(response){
  if(!response.body)throw unavailable();
  let size=0;const chunks=[];
  const reader=response.body.getReader();
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384)throw unavailable();chunks.push(Buffer.from(value));}}
  finally{try{await reader.cancel();}catch{}}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw unavailable();}
}
async function request(method,body){
  if(!credentialRegistryEnabled)throw unavailable();
  let resp;
  try{
    resp=await fetch(config.IOT_PROVISION_URL+'/v1/devices',{
      method,headers:{Authorization:'Bearer '+config.IOT_PROVISION_TOKEN,'Cache-Control':'no-store',
        ...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(method==='POST'?60000:25000)
    });
    if(!resp.ok){
      try{await resp.body?.cancel();}catch{}
      if(resp.status===404)throw boundedError(404,'device_not_found');
      if(resp.status===409)throw boundedError(409,'device_credential_conflict');
      if(resp.status===400)throw boundedError(400,'invalid_device_id');
      // Authentication or ambiguous transport failures never expose the sidecar response body.
      throw unavailable();
    }
    return await jsonBounded(resp);
  }catch(e){if(e?.status)throw e;throw unavailable();}
}
export function refreshRegistry(){
  if(!credentialRegistryEnabled||mutating)return Promise.resolve(false);
  if(reading)return reading;
  const captured=generation;
  reading=(async()=>{
    try{
      const parsed=inventory.parse(await request('GET'));
      if(captured!==generation||mutating)return false; // a concurrent mutation invalidated this snapshot
      const next=new Map(parsed.devices.map(d=>[d.id,d]));
      const changed=!lastReady||next.size!==snapshot.size||[...next].some(([id,v])=>snapshot.get(id)?.enabled!==v.enabled);
      registryLimit=parsed.maxDevices;
      snapshot=next;readAt=Date.now();lastReady=true;
      if(changed)emitRegistry();
      return true;
    }catch{
      if(captured===generation)invalidate();
      return false;
    }finally{reading=null;}
  })();
  return reading;
}
export async function startCredentialRegistry(){
  if(!credentialRegistryEnabled)return;
  if(!await refreshRegistry())log.warn('Credential registry unavailable; managed devices fail closed');
  if(!interval){interval=setInterval(()=>{void refreshRegistry();},POLL_MS);interval.unref();}
}
export async function mutateCredential(op,id,{before=async()=>{},after=async()=>{}}={}){
  managedId.parse(id);
  if(mutating)throw boundedError(409,'credential_operation_pending');
  if(!credentialRegistryEnabled||!registryReady())throw unavailable();
  if(!['add','rotate','revoke'].includes(op))throw boundedError(400,'invalid_request');
  const existing=snapshot.get(id);
  if(op==='add'&&existing)throw boundedError(409,'device_credential_conflict');
  if(op!=='add'&&!existing)throw boundedError(404,'device_not_found');
  mutating=true;invalidate();
  // Never automatically retry a mutation with an uncertain response. When
  // a new password is lost in transit, the owner can refresh and rotate again.
  try{
    // Invalidate previously known device state before any network mutation
    // which might succeed even if its credential response is lost.
    if(reading)await reading.catch(()=>{});
    await before();
    const result=(op==='revoke'?revokeResult:credentialResult).safeParse(await request('POST',{op,id}));
    if(!result.success||result.data.device.id!==id||result.data.device.enabled!==(op!=='revoke'))throw unavailable();
    await after(result.data.device);
    return result.data;
  }finally{
    mutating=false;
    // A read-only refresh, never a repeat mutation. Do not discard a verified
    // generated password only because the follow-up inventory read failed.
    if(reading)await reading.catch(()=>{});
    await refreshRegistry();
  }
}
