import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {parsePacket,hasSample,canActuate,publicDevice,commandBody,isFresh} from '../src/protocol.js';
const id='esp-lab',bootId=randomUUID(),common={protocolVersion:2,bootId};
const pkt=(kind,data,retain=false)=>parsePacket(`iot/${id}/${kind}`,Buffer.from(JSON.stringify(data)),retain);
const now=Date.now(),epoch='connection-a',ms=30000;
const live={_id:id,online:true,protocolVersion:2,bootId,lastSeen:new Date(now),lastReportAt:new Date(now),reportEpoch:epoch,presenceEpoch:epoch,telemetry:{relay:false}};

test('DHT error carries current outputs independently from a valid sensor sample',()=>{
  const report=pkt('telemetry',{...common,sensorState:'error',relay:true,rssi:-59});
  assert.equal(report.data.relay,true);assert.equal(hasSample(report.data),false);
  assert.deepEqual(pkt('status',{...common,online:true,sensorState:'error'}).data.sensorState,'error');
});
test('valid readings are a pair; zero is a sample, missing or inconsistent sample rejected',()=>{
  const m={...common,sensorState:'ok',temperature:0,humidity:0};
  assert.ok(hasSample(pkt('telemetry',m).data));
  for(const bad of [{...m,humidity:undefined},{...m,temperature:126},{...m,humidity:-1},{...m,sensorState:'error'},{...m,temperature:null}]) assert.equal(pkt('telemetry',bad),null);
});
test('retained status, telemetry and ACK never count as fresh',()=>{
  for(const k of ['status','ack','telemetry']) assert.equal(pkt(k,{...common,online:true},true),null);
});
test('legacy monitor input is accepted, but mixed or unsupported protocol versions are not',()=>{
  assert.ok(pkt('status',{online:true}));assert.ok(pkt('telemetry',{temperature:21,humidity:50}));
  assert.equal(pkt('status',{protocolVersion:3,bootId,online:true}),null);
  assert.equal(pkt('ack',{id:randomUUID(),ok:true}),null);
  assert.equal(pkt('telemetry',{...common,sensorState:'unknown',tasks:['unregistered']}),null);
});
test('reject malformed, oversized, unscoped messages without throwing',()=>{
  assert.equal(parsePacket('iot/'+id+'/status',Buffer.from('{'),false),null);
  for(const topic of ['iot/backend/status','iot/Other/status','iot/a/status','iot/esp-lab/cmd','iot/esp-lab/status/x'])assert.equal(parsePacket(topic,Buffer.from('{"online":true}'),false),null);
  assert.equal(parsePacket('iot/'+id+'/status',Buffer.alloc(4097),false),null);
});
test('requires a fresh online session and freshly advertised device-specific capability',()=>{
  assert.equal(canActuate(live,'relay',epoch,now,ms),null);
  assert.equal(canActuate(live,'led',epoch,now,ms),'unsupported');
  assert.equal(canActuate({...live,protocolVersion:1},'relay',epoch,now,ms),'upgrade_required');
  assert.equal(canActuate(live,'relay','new-epoch',now,ms),'device_offline');
  assert.equal(canActuate({...live,reportEpoch:null},'relay',epoch,now,ms),'state_unknown');
  assert.equal(canActuate({...live,lastReportAt:new Date(now-ms)},'relay',epoch,now,ms),'state_unknown');
  assert.equal(canActuate({...live,lastSeen:new Date(now-ms)},'relay',epoch,now,ms),'device_offline');
});
test('PC targets use explicit allowlisted capabilities; momentary OFF is never a valid request',()=>{
  const pc={...live,telemetry:{tasks:['lock']}};
  assert.equal(canActuate({...live,telemetry:{wake:false}},'wake',epoch,now,ms),'unsupported');
  assert.equal(canActuate({...live,telemetry:{wake:true}},'wake',epoch,now,ms),null);
  assert.equal(canActuate(pc,'lock',epoch,now,ms),null);assert.equal(canActuate(pc,'relay',epoch,now,ms),'unsupported');
  assert.equal(canActuate(pc,'shutdown',epoch,now,ms),'unsupported');
  assert.ok(commandBody.safeParse({target:'led',state:false}).success);
  for(const b of [{target:'wake',state:false},{target:'other',state:true},{target:'lock',state:1},{target:'lock',state:true,extra:1}]) assert.equal(commandBody.safeParse(b).success,false);
});
test('DB snapshots from previous backend sessions or future clocks do not show online or controls',()=>{
  const out=publicDevice(live,epoch,now,ms);
  assert.ok(out.online && out.controlReady);assert.equal('reportEpoch' in out,false);
  assert.equal(publicDevice(live,null,now,ms).online,false);
  assert.equal(publicDevice({...live,reportEpoch:null},epoch,now,ms).controlReady,false);
  for(const d of [null,'invalid',new Date(now+1)]) assert.equal(isFresh(d,now,ms),false);
});

test('healthy last-known reading is not presented as fresh after only a heartbeat or reconnect',()=>{
  const d={...live,sensorState:'ok',lastTelemetryAt:new Date(now),telemetry:{temperature:0,humidity:0}};
  assert.equal(publicDevice(d,epoch,now,ms).sensorReady,true);
  assert.equal(publicDevice({...d,lastTelemetryAt:new Date(now-ms)},epoch,now,ms).sensorReady,false);
  assert.equal(publicDevice({...d,sensorState:'error'},epoch,now,ms).sensorReady,false);
  assert.equal(publicDevice(d,'replacement',now,ms).sensorReady,false);
});

test('same-session rate limit preserves immediate reconnect, first report and offline transition',async()=>{
 const {allowReport}=await import('../src/protocol.js');
 const entries=new Map(),id='esp-1',a={bootId:'old',online:true},b={bootId:'new',online:true};
 assert.equal(allowReport(entries,id,'status',a,10000),true);
 assert.equal(allowReport(entries,id,'telemetry',a,10000),true);
 assert.equal(allowReport(entries,id,'status',a,10001),false);
 assert.equal(allowReport(entries,id,'telemetry',a,10001),false);
 assert.equal(allowReport(entries,id,'status',b,10002),true);
 assert.equal(allowReport(entries,id,'telemetry',b,10002),true);
 assert.equal(allowReport(entries,id,'status',{...b,online:false},10003),true);
 assert.equal(allowReport(entries,id,'status',b,10004),true);
 assert.equal(allowReport(entries,id,'ack',b,10004),true);
 assert.equal(allowReport(entries,id,'telemetry',b,11003),true);
 const small=new Map();for(let i=0;i<8;i++)allowReport(small,'esp-'+i,'telemetry',a,i,1000,2);
 assert.equal(small.size,2);
 const churn=new Map();
 for(let i=0;i<8;i++)assert.equal(allowReport(churn,id,'status',{bootId:'id-'+i,online:true},12000+i),true);
 assert.equal(allowReport(churn,id,'status',{bootId:'excess',online:true},12009),false);
 assert.equal(allowReport(churn,id,'status',{bootId:'fresh-window',online:true},13000),true);
});

test('ACK burst budget is independent by enrolled identity and packet kind',async()=>{
  const {allowReport}=await import('../src/protocol.js');
  const entries=new Map(),a={bootId:'fixture-session'};
  for(let i=0;i<16;i++)assert.equal(allowReport(entries,'esp-ci-1','ack',a,10000),true);
  for(let i=0;i<100;i++)assert.equal(allowReport(entries,'esp-ci-1','ack',a,10001),false);
  assert.equal(allowReport(entries,'esp-ci-1','status',{...a,online:true},10001),true);
  assert.equal(allowReport(entries,'esp-ci-1','telemetry',a,10001),true);
  assert.equal(allowReport(entries,'esp-ci-2','ack',a,10001),true);
  assert.equal(allowReport(entries,'esp-ci-1','ack',a,11000),true);
});
