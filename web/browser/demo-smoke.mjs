// Start the same --demo entry point on an ephemeral loopback port. No external
// requests, no MQTT and no writes to the simulated device API.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { once } from 'node:events';

await access('dist/index.html');
const child=spawn(process.execPath,['browser/fixture-server.mjs','--demo','--port','0'],{stdio:['ignore','pipe','pipe']});
const failure=AbortSignal.timeout(15000);
const base=await new Promise((resolve,reject)=>{
 let stdout='';
 const cleanup=()=>{child.stdout.off('data',onData);child.off('exit',onExit);failure.removeEventListener('abort',onAbort);};
 function onData(chunk){stdout+=chunk;const url=stdout.match(/DEMO_URL=(http:\/\/127\.0\.0\.1:\d+)/)?.[1];if(url){cleanup();resolve(url);}}
 function onExit(code){cleanup();reject(new Error(`demo stopped: ${code}`));}
 function onAbort(){cleanup();child.kill();reject(new Error('demo startup timeout'));}
 child.stdout.on('data',onData);child.once('exit',onExit);child.once('error',reject);
 failure.addEventListener('abort',onAbort,{once:true});
});
child.stderr.pipe(process.stderr);
const request=(path,opts={})=>fetch(base+path,{...opts,signal:opts.signal??AbortSignal.timeout(6000)});
let reader;
try{
 const html=await request('/');
 assert.equal(html.status,200);
 assert.match(await html.text(),/id="root"/);
 const me=await (await request('/api/auth/me')).json();
 assert.deepEqual(me.permissions,['device:read']);
 assert.equal(me.role,'viewer');
 assert.equal(me.demo,true);
 const devices=await (await request('/api/devices')).json();
 assert.equal(devices.length,3);
 assert.ok(devices.every(d=>!d.controlReady));
 const history=await (await request('/api/devices/lab-a/telemetry?limit=500&minutes=60')).json();
 assert.ok(history.length>100&&history.length<=500);
 const short=await (await request('/api/devices/lab-a/telemetry?limit=500&minutes=15')).json();
 assert.ok(short.length<history.length&&short.length>0);
 assert.ok(short.every(r=>Date.parse(r.ts)>Date.now()-16*60000));
 assert.equal((await request('/api/devices/lab-a/telemetry?limit=501')).status,400);
 assert.equal((await request('/api/devices/lab-a/telemetry?minutes=43201')).status,400);
 for(const [method,path] of [
    ['POST','/api/auth/login'],['POST','/api/auth/logout'],['POST','/api/devices/lab-a/commands'],
    ['PATCH','/api/devices/lab-a'],['DELETE','/api/devices/lab-a'],
    ['POST','/api/alerts/fixture-alert/ack'],['POST','/_fixture/pulse'],
    ['POST','/_fixture/disconnect'],['GET','/_fixture/counts']
 ]){
   const res=await request(path,{method,...(method==='GET'?{}:{headers:{'content-type':'application/json'},body:'{}'})});
   assert.equal(res.status,405,`${method} ${path} denied`);
   assert.equal((await res.json()).error,'demo_read_only');
 }
 const stream=await request('/api/stream',{signal:AbortSignal.timeout(14000)});
 assert.match(stream.headers.get('content-type'),/text\/event-stream/);
 reader=stream.body.getReader(); const decoder=new TextDecoder(); let buffer='', live;
 const readDeadline=Date.now()+12500;
 while(!live&&Date.now()<readDeadline){
   const {value,done}=await reader.read();
   if(done)break;
   buffer+=decoder.decode(value,{stream:true});
   const records=buffer.split('\n\n');buffer=records.pop();
   for(const record of records){
     if(record.startsWith('event: telemetry\n')){
       const event=JSON.parse(record.split('\n').find(line=>line.startsWith('data: ')).slice(6));
       if(event.deviceId==='lab-a')live=event;
     }
   }
 }
 assert.ok(live,'demo must emit one live synthetic telemetry sample');
 assert.ok(Date.parse(live.ts)>Date.parse(history.at(-1).ts));
 const latest=await (await request('/api/devices/lab-a/telemetry?limit=1')).json();
 assert.equal(latest[0]._id,live._id);
 console.log('PASS: demo localhost, viewer only, mutations refused, bounded history, live synthetic SSE.');
}finally{
 if(reader)await reader.cancel().catch(()=>{});
 if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
}
