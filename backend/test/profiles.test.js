import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {bindingSchema,acceptsReport,compatibility,completion} from '../src/profiles.js';
import {parsePacket,publicDevice,commandBody,canActuate} from '../src/protocol.js';
const now=Date.now(), epoch='current', at=new Date(now), bootId=randomUUID();
const audio={profile:'audio.v1',board:'esp32-s3-n16r8'};
const session={protocolVersion:3,bootId};
const manifest={...audio,fwVersion:'0.4.0',capabilities:['audio.health','audio.measure','audio.testTone']};
const device={...session,online:true,manifest,binding:{...audio,actions:['audio.measure']},
  lastSeen:at,lastReportAt:at,reportEpoch:epoch,presenceEpoch:epoch,
  telemetry:{profile:audio.profile,micReady:true,speakerReady:true,busy:false}};
const packet=(kind,data)=>parsePacket('iot/test-s3/'+kind,Buffer.from(JSON.stringify({...session,...data})),false)?.data;
test('board compatibility, owner policy, immutable capability set and fresh report',()=>{
  assert.equal(compatibility({...device,binding:null}),'unassigned');
  assert.equal(compatibility({...device,binding:{...audio,board:'esp32'}}),'profile_mismatch');
  assert.equal(compatibility({...device,manifest:{...manifest,capabilities:['audio.health','relay.set']}}),'invalid_capabilities');
  assert.ok(!bindingSchema.safeParse({...audio,board:'esp8266'}).success);
  assert.ok(!bindingSchema.safeParse({...audio,actions:['camera.configure']}).success);
  assert.ok(!packet('status',{online:true,manifest:{...manifest,capabilities:['audio.health','audio.health']}}));
  assert.ok(packet('status',{online:true,manifest}));
  assert.deepEqual(publicDevice(device,epoch,now,30000).availableActions,['audio.measure']);
  const check=(d,a)=>canActuate(d,a,epoch,now,30000);
  assert.equal(check(device,'audio.testTone'),'unsupported');
  assert.equal(check(device,'audio.measure'),null);
  assert.equal(check({...device,telemetry:{...device.telemetry,busy:true}},'audio.measure'),'unsupported');
  assert.equal(check({...device,lastReportAt:new Date(now-30000)},'audio.measure'),'state_unknown');
  assert.equal(check({...device,protocolVersion:2,telemetry:{relay:false}},'relay'),'upgrade_required');
});
test('typed telemetry rejects foreign fields, undeclared outputs and binary data',()=>{
  assert.ok(!packet('telemetry',{...device.telemetry,temperature:25}));
  assert.ok(!packet('telemetry',{profile:'camera.v1',cameraReady:true,busy:false,image:'bytes'}));
  const report=packet('telemetry',{profile:'relay.v1',relay:false,led:true});
  assert.equal(acceptsReport(device,report),false);
  const profile={profile:'relay.v1',board:'esp8285'};
  const relay={...device,binding:{...profile,actions:[]},manifest:{...profile,capabilities:['relay.set']}};
  assert.equal(acceptsReport(relay,report),false);
  assert.equal(acceptsReport(relay,packet('telemetry',{profile:profile.profile,relay:false})),true);
  assert.equal(publicDevice({...device,protocolVersion:2,binding:null,manifest:null,telemetry:{rssi:-58}},epoch,now,30000).deviceType,'unknown');
});
test('bounded parameters and action-specific completion data',()=>{
  const call={requestId:randomUUID(),bootId,action:'audio.volume',params:{volume:10}};
  assert.ok(commandBody.safeParse(call).success);
  for(const params of [{volume:101},{volume:'0'},{volume:12,url:'untrusted'},{}])
    assert.equal(commandBody.safeParse({...call,params}).success,false);
  const ack={id:randomUUID(),action:call.action,phase:'completed'};
  assert.ok(!packet('ack',{...ack,result:{played:true}}));
  assert.ok(!packet('ack',{...ack,phase:'accepted',result:{volume:10}}));
  assert.equal(completion(call,packet('ack',{...ack,result:{volume:11}})).error,'state_mismatch');
  assert.equal(completion(call,packet('ack',{...ack,result:{volume:10}})).status,'acked');
});
