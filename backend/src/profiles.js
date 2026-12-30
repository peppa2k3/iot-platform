// All trusted profiles live on the server. MQTT input never names a module,
// permission, URL, UI component or an arbitrary action handler.
import { z } from 'zod';

const strict = fields => z.object(fields).strict();
const integer = (min,max) => z.number().int().min(min).max(max);
const unique = schema => z.array(schema).max(16).refine(a=>new Set(a).size===a.length);
const slug = z.string().regex(/^[a-z][a-zA-Z0-9.-]{1,39}$/);
const version = {protocolVersion:z.literal(3),bootId:z.string().uuid()};
const rssi = integer(-150,0).optional();
const outputNames = ['relay','fan','led','buzzer'];
const outputFields = Object.fromEntries(outputNames.map(k=>[k,z.boolean().optional()]));
const sensor = 'environment.read';
const boards = ['esp8266','esp8285','esp32','esp32-c3','esp32-s2','esp32-s3','esp32-s3-n16r8'];
const peak = integer(0,32768);
const volume = integer(0,100);
const noArgs = strict({});
const outputActions = Object.fromEntries(outputNames.map(name=>[name+'.set',{
  resource:name, params:strict({state:z.boolean()}),result:strict({state:z.boolean()}),
  ready:t=>typeof t[name]==='boolean',
}]));
// Every v3 action defines a concurrency group, bounded input and result.
// Browser commands refer to mailbox IDs only. MQTT carries a one-use ticket instead.
const fromBox = strict({mediaId:z.string().uuid()});
const transferred = strict({bytes:integer(1,320044)});
const actions = new Map(Object.entries({
  ...outputActions,
  'audio.testTone':{resource:'audio',params:noArgs,result:strict({played:z.boolean()}),ready:t=>t.speakerReady},
  'audio.measure':{resource:'audio',params:strict({durationMs:integer(500,8000)}),
    result:strict({peak,gaps:integer(0,1000)}),ready:t=>t.micReady,private:true},
  'audio.loopback':{resource:'audio',params:strict({durationMs:integer(500,3000)}),
    result:strict({peak,played:z.boolean()}),ready:t=>t.micReady&&t.speakerReady,private:true},
  'audio.volume':{resource:'audio',params:strict({volume}),result:strict({volume}),ready:t=>t.speakerReady},
  'audio.play':{resource:'audio',params:fromBox,result:strict({played:z.literal(true)}),ready:t=>t.speakerReady,private:true},
  'audio.capture':{resource:'audio',params:noArgs,result:strict({bytes:z.literal(160044)}),ready:t=>t.micReady,private:true},
  'file.receive':{resource:'audio',params:fromBox,result:transferred,ready:()=>true,private:true},
  'file.send':{resource:'audio',params:noArgs,result:transferred,ready:t=>t.fileBytes>0,private:true},
  'camera.configure':{resource:'camera',params:strict({quality:integer(10,63)}),
    result:strict({quality:integer(10,63)}),ready:t=>t.cameraReady,private:true},
}));
const outputCaps=Object.keys(outputActions);
const profileDefinitions = [
  {profile:'environment.v1',label:'Môi trường',boards,required:[sensor],actions:outputCaps},
  {profile:'relay.v1',label:'Đầu ra số',boards,required:[],actions:outputCaps},
  {profile:'audio.v1',label:'Âm thanh',boards:['esp32','esp32-s3','esp32-s3-n16r8'],
    required:['audio.health'],actions:['audio.testTone','audio.measure','audio.loopback','audio.volume','audio.play','audio.capture','file.receive','file.send']},
  {profile:'camera.v1',label:'Camera',boards:['esp32-cam','esp32-s3','esp32-s3-n16r8'],
    required:['camera.health'],actions:['camera.configure']},
];
const profiles = new Map(profileDefinitions.map(p=>[p.profile,p]));
export const catalog = profileDefinitions.map(p=>({...p,ownerActions:p.actions.filter(a=>actions.get(a).private)}));
export const bindingSchema = strict({
  profile:slug,board:slug,actions:unique(slug).default([]),
}).refine(b=>{
  const p=profiles.get(b.profile);
  return p?.boards.includes(b.board) && b.actions.every(a=>p.actions.includes(a));
});
const manifest = strict({
  profile:slug,board:slug,fwVersion:z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z0-9.-]{1,24})?$/),
  capabilities:unique(slug).transform(a=>a.sort()),
});
export const status3=z.discriminatedUnion('online',[
  strict({...version,online:z.literal(true),manifest}),
  strict({...version,online:z.literal(false)}),
]);
const env = {...version,profile:z.literal('environment.v1'),rssi,...outputFields};
export const telemetry3=z.union([
  strict({...env,sensorState:z.literal('ok'),temperature:z.number().min(-40).max(125),humidity:z.number().min(0).max(100)}),
  strict({...env,sensorState:z.enum(['unknown','error'])}),
  strict({...version,profile:z.literal('relay.v1'),rssi,...outputFields})
    .refine(t=>outputNames.some(n=>n in t)),
  strict({...version,profile:z.literal('audio.v1'),rssi,micReady:z.boolean(),speakerReady:z.boolean(),
    busy:z.boolean(),fileBytes:integer(0,320044).optional(),volume:volume.optional(),peak:peak.optional(),gaps:integer(0,1000).optional()}),
  strict({...version,profile:z.literal('camera.v1'),rssi,cameraReady:z.boolean(),
    busy:z.boolean(),quality:integer(10,63).optional(),frames:integer(0,2147483647).optional()}),
]);

export function compatibility(d) {
  const b=d.binding, m=d.manifest;
  if(b&&!d.bootId)return 'awaiting_manifest';
  if(d.protocolVersion!==3) return b?'upgrade_required':'legacy';
  if(!m)return 'awaiting_manifest';
  const p=profiles.get(m.profile);
  if(!p || !p.boards.includes(m.board))return 'unsupported_profile';
  if(!p.required.every(c=>m.capabilities.includes(c)) ||
     !m.capabilities.length || m.capabilities.some(c=>!p.required.includes(c)&&!p.actions.includes(c)))
    return 'invalid_capabilities';
  if(!b)return 'unassigned';
  return b.profile===m.profile && b.board===m.board?'matched':'profile_mismatch';
}

export function acceptsReport(d,t) {
  if(compatibility(d)!=='matched'||d.manifest.profile!==t.profile)return false;
  return outputNames.every(k=>!(k in t)||d.manifest.capabilities.includes(k+'.set'));
}
export function isPrivateAction(a){return actions.get(a)?.private===true;}
export function permitted(d,a) {
  return compatibility(d)==='matched' && d.binding.actions.includes(a) &&
    d.manifest.capabilities.includes(a) && actions.has(a);
}
export function actionable(d,a) {
  const t=d.telemetry;
  return permitted(d,a) && t?.profile===d.manifest.profile && !t.busy && actions.get(a).ready(t)===true;
}
export function describe(d) {
  const match=compatibility(d), t=d.telemetry??{};
  const profile=d.binding?.profile??d.manifest?.profile;
  // Only infer for legacy firmware which cannot identify itself. RSSI alone is not a DHT.
  const legacy=t.tasks?'pc':d.sensorState==='error'||Number.isFinite(t.temperature)||d.lastTelemetryAt?
    'environment':outputNames.some(k=>typeof t[k]==='boolean')?'relay':'unknown';
  return {
    deviceType:profiles.has(profile)?profile.split('.')[0]:match==='legacy'?legacy:'unknown',
    compatibility:match,
    capabilities:d.manifest?.capabilities??outputNames.filter(k=>typeof t[k]==='boolean'),
    actions:match==='matched'?d.binding.actions.filter(a=>permitted(d,a)):[],
  };
}
export const actionBody=z.discriminatedUnion('action',[...actions].map(([action,def])=>
  strict({action:z.literal(action),params:def.params,bootId:z.string().uuid(),requestId:z.string().uuid()})));
export const resourceFor=action=>actions.get(action).resource;
const ackBase={...version,id:z.string().uuid(),action:z.enum([...actions.keys()])};
export const ack3=z.union([
  strict({...ackBase,phase:z.enum(['accepted','running'])}),
  strict({...ackBase,phase:z.literal('failed'),error:z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)}),
  ...[...actions].map(([action,def])=>strict({...ackBase,action:z.literal(action),phase:z.literal('completed'),result:def.result})),
]);
export function completion(c,ack) {
  if(ack.phase==='failed')return {status:'failed',error:ack.error};
  for(const key of ['state','quality','volume']){
    if(key in (c.params ?? {})&&ack.result[key]!==c.params[key])return {status:'failed',error:'state_mismatch'};
  }
  if(ack.result.played===false)return {status:'failed',error:'playback_failed'};
  return {status:'acked',result:ack.result};
}
