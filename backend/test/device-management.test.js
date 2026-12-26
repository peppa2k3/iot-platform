import test from 'node:test';
import assert from 'node:assert/strict';
import { publicDevice } from '../src/protocol.js';

Object.assign(process.env,{MONGO_URL:'mongodb://unopened.invalid/test',JWT_SECRET:'fixture-not-used-by-tests'.repeat(2),
  MQTT_URL:'mqtt://unopened.invalid',MQTT_PASSWORD:'unused-fixture'});
const {metadataSchema,ensureEnrolledDevice,resetDevicePresence,updateDeviceMetadata}=await import('../src/device-management.js');
const {Device}=await import('../src/db.js');
const {Audit}=await import('../src/audit.js');
const id='esp-device',now=Date.now(),epoch='epoch',ms=30000;
const query=value=>({lean:async()=>value});

test('metadata is strictly limited to owner editable values; trim labels and reject raw updates',()=>{
  assert.deepEqual(metadataSchema.parse({name:' Lab ',location:'  Room  ',group:' Zone ',commissioned:false}),
    {name:'Lab',location:'Room',group:'Zone',commissioned:false});
  for(const invalid of [{},{name:' '},{name:'x'.repeat(61)},{group:'a\u0000b'},{commissioned:'true'},
    {_id:id},{online:true},{bootId:'spoof'},{$set:{online:true}},{telemetry:{led:true}}])
    assert.equal(metadataSchema.safeParse(invalid).success,false);
});

test('pending device cannot be shown as connected until matching enrolled observation',()=>{
  const pending={_id:id,enrolledAt:new Date(now),lastSeen:new Date(now),online:true,presenceEpoch:epoch,
    protocolVersion:2,reportEpoch:epoch,lastReportAt:new Date(now),blockedBootId:'prior'};
  const x=publicDevice(pending,epoch,now,ms);
  assert.equal(x.lifecycle,'pending');assert.equal(x.online,false);assert.equal(x.controlReady,false);
  assert.equal(x.commissioned,false);assert.equal('blockedBootId'in x,false);
  const live={...pending,enrollmentSeenAt:new Date(now)};
  assert.equal(publicDevice(live,epoch,now,ms).lifecycle,'online');
  assert.equal(publicDevice(live,'new',now,ms).lifecycle,'offline');
  assert.equal(publicDevice({_id:id,room:'legacy',lastSeen:new Date(now)},epoch,now,ms).location,'legacy');
});

test('materialization uses setOnInsert only; existing metadata not overwritten',async t=>{
  const row={_id:id,name:'Existing'};
  const stub=t.mock.method(Device,'findOneAndUpdate',(filter,update,options)=>{
    assert.deepEqual(filter,{_id:id});
    assert.deepEqual(Object.keys(update),['$setOnInsert']);
    assert.equal(update.$setOnInsert.online,false);assert.equal(options.upsert,true);
    return query(row);
  });
  assert.deepEqual(await ensureEnrolledDevice(id),row);assert.equal(stub.mock.callCount(),1);
});

test('reset invalidates presence and commissioning without deleting history or metadata',async t=>{
  const calls=[];
  t.mock.method(Device,'findOneAndUpdate',(filter,update)=>{
    calls.push({filter,update});return query({_id:id,online:false});
  });
  await resetDevicePresence(id);
  const reset=calls[1].update[0].$set;
  assert.equal(reset.enrollmentSeenAt,null);assert.equal(reset.online,false);assert.equal(reset.commissioned,false);
  assert.equal(reset.bootId,null);assert.equal(reset.reportEpoch,null);assert.deepEqual(reset.telemetry,{});
  assert.deepEqual(reset.blockedBootId,{$ifNull:['$bootId','$blockedBootId']});
  for(const key of ['name','location','group','lastSeen','firstSeen'])assert.equal(key in reset,false);
});

test('commission requires prior observed enrollment and does not mutate presence',async t=>{
  const row={_id:id,commissioned:true};
  t.mock.method(Audit,'create',async()=>({}));
  const stub=t.mock.method(Device,'findOneAndUpdate',(filter,update)=>{
    assert.ok(filter.$or.some(x=>x.enrollmentSeenAt?.$type==='date'));
    assert.deepEqual(update,{$set:{commissioned:true,location:'Zone',room:'Zone'}});
    return query(row);
  });
  assert.deepEqual(await updateDeviceMetadata(id,{commissioned:true,location:'Zone'},'owner'),row);
  assert.equal(stub.mock.callCount(),1);
  stub.mock.restore();
  t.mock.method(Device,'findOneAndUpdate',()=>query(null));
  t.mock.method(Device,'exists',async()=>true);
  await assert.rejects(updateDeviceMetadata(id,{commissioned:true},'owner'),e=>e.code==='device_not_seen'&&e.status===409);
});
