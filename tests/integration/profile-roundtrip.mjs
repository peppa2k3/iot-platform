import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// One disposable TLS client in the existing managed lifecycle fixture.
// Exercises the real API, DB, broker and ACL. No media or physical outputs.
export const audioBinding={profile:'audio.v1',board:'esp32-s3-n16r8',
  actions:['audio.measure','audio.testTone','audio.volume']};

export async function profileRoundTrip({peer,id},request,wait) {
  const url='/api/devices/'+id+'/commands';
  const device=async()=> (await (await request('/api/devices')).json()).find(d=>d._id===id);
  const latest=async()=> (await (await request(url)).json())[0];
  const topic='iot/'+id+'/';
  const send=(kind,fields)=>peer.publishAsync(topic+kind,JSON.stringify(fields),{qos:1});
  const version={protocolVersion:3,bootId:randomUUID()};
  const manifest={profile:audioBinding.profile,board:audioBinding.board,fwVersion:'0.4.0-test',
    capabilities:['audio.health','audio.measure','audio.testTone','audio.loopback']};
  const messages=[];
  await peer.subscribeAsync(topic+'cmd',{qos:1});
  const collect=(_,buf)=>messages.push(JSON.parse(buf));
  peer.on('message',collect);
  await send('status',{...version,online:true,manifest:{...manifest,board:'esp32'}});
  await wait(async()=> (await device())?.compatibility==='profile_mismatch','untrusted board');
  const call={action:'audio.measure',params:{durationMs:3000},bootId:version.bootId,requestId:randomUUID()};
  const post=(body,expected)=>request(url,{method:'POST',body,expected});
  await post(call,409);
  version.bootId=randomUUID();
  await send('status',{...version,online:true,manifest});
  await send('telemetry',{...version,profile:manifest.profile,micReady:true,speakerReady:true,busy:false,rssi:-52});
  await wait(async()=> (await device())?.controlReady,'manifest + current report');
  assert.deepEqual((await device()).availableActions,['audio.measure','audio.testTone']);
  await post(call,409); // stale session
  call.bootId=version.bootId;
  await post({...call,action:'audio.loopback'},409); // only device offers it
  await post({...call,action:'audio.volume',params:{volume:10}},409); // only owner allows it
  await post({...call,params:{durationMs:9000}},400);
  const cmd=await (await post(call,202)).json();
  await wait(()=>messages.some(m=>m.id===cmd._id),'v3 command');
  const wire=messages.find(m=>m.id===cmd._id);
  assert.equal(wire.bootId,version.bootId);
  assert.equal(wire.action,call.action);
  assert.deepEqual(wire.params,call.params);
  await post({...call,requestId:randomUUID(),action:'audio.testTone',params:{}},409);
  const ack={...version,id:wire.id,action:wire.action};
  await send('ack',{...ack,phase:'running'});
  await send('ack',{...ack,phase:'accepted'});
  await send('ack',{id:wire.id,bootId:wire.bootId,ok:true}); // v2 cannot complete a v3 command
  await wait(async()=> (await latest())?.phase==='running','running phase');
  const result={peak:420,gaps:0};
  await send('ack',{...ack,phase:'completed',result});
  await wait(async()=> (await latest())?.status==='acked','final result');
  assert.deepEqual((await latest()).result,result);
  await post(call,409); // HTTP replay
  peer.off('message',collect);
  console.log('PASS v3 profile mismatch, permission intersection, resource lock, ACK phases and duplicate request');
}
