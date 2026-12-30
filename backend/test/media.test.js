import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import {validWav,MAX_BYTES} from '../src/media.js';
import {commandBody} from '../src/protocol.js';

Object.assign(process.env,{MONGO_URL:'mongodb://unopened.invalid/test',ADMIN_USER:'testowner',
  JWT_SECRET:'unit-test-only'.repeat(4),MQTT_URL:'mqtt://unopened.invalid',MQTT_PASSWORD:'unused-fixture'});
const {createApp}=await import('../src/api.js');
const {Command,handleAck}=await import('../src/commands.js');
const {Device}=await import('../src/db.js');
const {Audit}=await import('../src/audit.js');
function wav(){
  const b=Buffer.alloc(160044);
  b.write('RIFF');b.write('WAVEfmt ',8);b.write('data',36);
  for(const [i,n] of [[4,b.length-8],[16,16],[24,16000],[28,32000],[40,b.length-44]])b.writeUInt32LE(n,i);
  for(const [i,n] of [[20,1],[22,1],[32,2],[34,16]])b.writeUInt16LE(n,i);
  b.writeInt16LE(-1024,44);
  return b;
}
test('canonical WAV only, media commands cannot provide URLs, paths, tickets or duration',()=>{
  assert.ok(validWav(wav()));
  for(const i of [0,4,15,16,20,22,24,28,32,34,36,40]){
    const b=wav();b[i]^=1;assert.ok(!validWav(b));
  }
  for(const params of [{ticket:randomUUID()},{url:'https://invalid'},{path:'../secret'},{durationMs:80000}]){
    for(const action of ['audio.play','audio.capture','file.receive','file.send'])
      assert.ok(!commandBody.safeParse({action,bootId:randomUUID(),requestId:randomUUID(),params}).success);
  }
});
test('real API, simulated Mongo and MQTT: owner upload, capture/relay, one-shot sessions and ACK',async t=>{
  const actions=['audio.capture','audio.play','file.receive','file.send'];
  const binding={board:'esp32-s3-n16r8',profile:'audio.v1',actions};
  const devices=new Map(['esp-a','esp-b'].map(id=>[id,{_id:id,binding,
    manifest:{...binding,capabilities:['audio.health',...actions]},protocolVersion:3,
    bootId:randomUUID(),policyRevision:randomUUID(),online:true,lastSeen:new Date(),lastReportAt:new Date(),
    presenceEpoch:'epoch',reportEpoch:'epoch',telemetry:{profile:'audio.v1',micReady:true,speakerReady:true,fileBytes:4}}]));
  const lean=value=>({lean:async()=>value});
  const records=new Map();
  let packet;
  const mqtt={connected:true,presenceEpoch:'epoch',publish(topic,raw,opts){
    assert.equal(opts.retain,false);assert.equal(opts.qos,1);
    packet=JSON.parse(raw);
    assert.deepEqual(Object.keys(packet.params),['ticket']);
  }};
  const user=mongoose.model('User');
  t.mock.method(user,'findById',id=>lean({active:true,username:id.startsWith('1')?'testowner':'operator',
    role:id.startsWith('1')?'admin':'operator',tokenVersion:0}));
  t.mock.method(Device,'findById',id=>lean(devices.get(id)));
  t.mock.method(Device,'exists',async f=>devices.has(f._id));
  t.mock.method(Audit,'create',async()=>{});
  t.mock.method(Command,'create',async c=>{
    const doc=new Command(c);
    records.set(c._id,doc.toObject());
    return doc;
  });
  t.mock.method(Command,'exists',async f=>records.get(f._id)?.status==='pending');
  t.mock.method(Command,'findOne',f=>lean(records.get(f._id)));
  t.mock.method(Command,'findOneAndUpdate',(f,u)=>lean(Object.assign(records.get(f._id),u.$set)));
  const server=createApp(mqtt,{serveUi:true}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const host='http://127.0.0.1:'+server.address().port+'/api';
  const cookie=n=>'token='+jwt.sign({sub:n.repeat(24),v:0},process.env.JWT_SECRET);
  const request=(path,options={},who='1')=>fetch(host+path,{...options,
    headers:{...(who?{cookie:cookie(who)}:{}),...options.headers}});
  const octet={'Content-Type':'application/octet-stream'};
  const post=(body,kind)=>request('/media?kind='+kind,{method:'POST',headers:octet,body});
  const issue=async(device,action,params={},who='1',expected=202)=>{
    const res=await request('/devices/'+device+'/commands',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({action,params,requestId:randomUUID(),bootId:devices.get(device).bootId})},who);
    const c=await res.json();
    assert.equal(res.status,expected,JSON.stringify(c));
    if(expected!==202)return;
    assert.equal(packet.id,c._id);
    assert.ok(!JSON.stringify([c,records.get(c._id)]).includes(packet.params.ticket));
    assert.equal(+new Date(packet.expiresAt)-new Date(packet.issuedAt),60000);
    return packet.params.ticket;
  };
  const transfer=(ticket,body)=>request('/media/transfer',{method:body?'PUT':'GET',body,
    headers:{...octet,Authorization:'Bearer '+ticket}},null);
  const complete=async(result,expected='acked')=>{
    const c=records.get(packet.id);
    await handleAck(c.deviceId,{...packet,phase:'completed',result},'epoch');
    assert.equal(c.status,expected);
  };
  assert.equal((await request('/media',{},null)).status,401);
  assert.equal((await request('/media',{},'2')).status,403);
  await issue('esp-a','audio.capture',{},'2',403);
  assert.equal((await post(Buffer.alloc(9),'wav')).status,422);
  assert.equal((await post(Buffer.alloc(MAX_BYTES+1),'file')).status,413);
  const file=Buffer.from([0,255,0,5]);
  const upload=await post(file,'file');
  assert.equal(upload.status,201);
  const {id}=await upload.json();
  await issue('esp-b','audio.play',{mediaId:id},'1',422);
  const receive=await issue('esp-a','file.receive',{mediaId:id});
  assert.equal((await transfer(receive,file)).status,403);
  assert.deepEqual(Buffer.from(await (await transfer(receive)).arrayBuffer()),file);
  assert.equal((await transfer(receive)).status,403);
  await complete({bytes:4});
  const send=await issue('esp-a','file.send');
  assert.equal((await transfer(send,file)).status,201);
  assert.equal((await transfer(send,file)).status,403);
  await complete({bytes:4});
  const [relayed]=await (await request('/media')).json();
  assert.equal(relayed.source,'esp-a');
  const next=await issue('esp-b','file.receive',{mediaId:relayed.id});
  assert.deepEqual(Buffer.from(await (await transfer(next)).arrayBuffer()),file);
  await complete({bytes:3},'failed');
  const capture=await issue('esp-a','audio.capture');
  assert.equal((await transfer(capture,wav())).status,201);
  await complete({bytes:160044});
  const [recording]=await (await request('/media')).json();
  assert.equal(recording.kind,'wav');
  const play=await issue('esp-b','audio.play',{mediaId:recording.id});
  assert.deepEqual(Buffer.from(await (await transfer(play)).arrayBuffer()),wav());
  await complete({played:true});
  await issue('esp-a','audio.play',{mediaId:recording.id});
  await complete({played:true},'failed');
  assert.equal((await transfer(packet.params.ticket)).status,403);
  const old=await issue('esp-b','audio.capture');
  devices.get('esp-b').bootId=randomUUID();
  assert.equal((await transfer(old,wav())).status,403);
  const revoked=await issue('esp-a','file.send');
  devices.get('esp-a').policyRevision=randomUUID();
  assert.equal((await transfer(revoked,file)).status,403);
  assert.equal((await request('/media/'+id,{method:'DELETE'})).status,204);
  assert.equal((await request('/media/'+id)).status,404);
});
