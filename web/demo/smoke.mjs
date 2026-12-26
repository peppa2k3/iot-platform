import assert from 'node:assert/strict';
const base=process.argv[2]??'http://127.0.0.1:8080';
assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
const get=async(path,opts={})=>fetch(base+path,{...opts,signal:AbortSignal.timeout(12000)});
let r=await get('/');assert.equal(r.status,200);assert.match(r.headers.get('x-robots-tag'),/noindex/);
assert.equal((await get('/?infra_check=0123456789abcdef')).status,200);
assert.equal((await get('/?infra_check=0123456789abcdef&other=1')).status,404);
assert.equal((await get('/?infra_check=invalid')).status,404);
const html=await r.text();assert.match(html,/assets\/.*\.js/);
r=await get('/health');assert.deepEqual(await r.json(),{status:'ok',mode:'public-readonly-demo'});
r=await get('/api/auth/me');const me=await r.json();assert.deepEqual(me.permissions,['device:read']);assert.equal(me.demo,true);
const devices=await (await get('/api/devices')).json();assert.equal(devices.length,3);assert.ok(devices.every(d=>!d.controlReady));
for(const [path,method] of [['/api/devices/lab-a/commands','POST'],['/api/alerts','DELETE'],['/_fixture/pulse','POST'],['/api/auth/logout','POST'],['/api/devices/lab-a','PATCH']])assert.equal((await get(path,{method})).status,405);
for(const path of ['/_fixture/counts','/demo/server.mjs','/package.json','/api/unknown'])assert.equal((await get(path)).status,404);
assert.equal((await get('/api/devices/lab-a/telemetry?limit=501')).status,400);
assert.equal((await get('/api/devices/lab-a/telemetry?limit=1&limit=2')).status,400);
assert.equal((await (await get('/api/devices/lab-a/telemetry?limit=10')).json()).length,10);
r=await get('/api/stream');const reader=r.body.getReader();let data='';try{while(!data.includes('event: telemetry')){const part=await reader.read();assert.ok(!part.done);data+=new TextDecoder().decode(part.value);}}finally{await reader.cancel();}
console.log('PASS public readonly demo HTTP, explicit viewer, mutation refusal, bounded history, synthetic live SSE');
