import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const hex=n=>randomBytes(n).toString('hex');
const base={REAL_DEPLOYMENT:'true',SITE_ORIGIN:'https://iot.example.invalid',COOKIE_SECURE:'true',MONGO_HOST:'infra-iot-platform-real-v1-mongo-1',MONGO_DB:'iot',MONGO_USER:'iot_app',MONGO_PASSWORD:hex(24),MQTT_URL:'mqtt://infra-iot-platform-real-v1-mosquitto-1:1883',MQTT_PASSWORD:hex(24),JWT_SECRET:hex(32),ADMIN_USER:'iot-admin',ADMIN_PASSWORD:hex(24),PC_CONTROL_ENABLED:'false'};
function check(overrides={}){return spawnSync(process.execPath,['--input-type=module','-e','await import("./src/config.js")'],{cwd:new URL('../',import.meta.url),env:{...base,...overrides},encoding:'utf8'});}
test('valid deployment config including optional enrollment restriction',()=>{
 assert.equal(check().status,0);assert.equal(check({DEVICE_IDS:'esp32-01,esp32-02'}).status,0);
});
test('real config refuses HTTP/insecure cookie, unsafe dependencies, weak or shared secret, default owner, PC actions',()=>{
 for(const bad of [{SITE_ORIGIN:'http://iot.example.invalid'},{COOKIE_SECURE:'false'},{MONGO_USER:'root'},{MONGO_HOST:'mongo'},{MQTT_URL:'mqtt://mosquitto:1883'},{MONGO_URL:'mongodb://mongo'},{MQTT_URL:'mqtt://evil.invalid'},{ADMIN_PASSWORD:'password'},{ADMIN_PASSWORD:base.MQTT_PASSWORD},{ADMIN_USER:'admin'},{JWT_SECRET:'a'.repeat(64)},{PC_CONTROL_ENABLED:'true'},{DEVICE_IDS:'backend'},{DEVICE_IDS:'esp32-01,esp32-01'}])assert.notEqual(check(bad).status,0,JSON.stringify(bad).replaceAll(base.MQTT_PASSWORD,'REDACTED'));
});

test('managed endpoint requires private qualified service, independent secret, read-only CA location, no static list',()=>{
 const managed={IOT_PROVISION_URL:'http://infra-iot-platform-real-v1-provisioner-1:8091',IOT_PROVISION_TOKEN:hex(32),IOT_CA_PATH:'/run/iot/ca.crt'};
 assert.equal(check(managed).status,0);
 for(const bad of [{IOT_PROVISION_URL:'http://evil.invalid:8091'},{IOT_PROVISION_URL:'http://provisioner:8091'},{IOT_PROVISION_TOKEN:base.JWT_SECRET},{IOT_CA_PATH:'/etc/shadow'},{DEVICE_IDS:'esp32-01'},{IOT_PROVISION_TOKEN:''}])assert.notEqual(check({...managed,...bad}).status,0);
});

test('real proxy API: one trusted hop, origin gate before auth, readiness fails without dependencies',()=>{
 const script = `
 import assert from 'node:assert/strict';
 const { createApp }=await import('./src/api.js');
 const { ROLES }=await import('./src/auth.js');
 assert.ok(!ROLES.admin.includes('pc:control'));
 const app=createApp({connected:false},{serveUi:true});
 assert.equal(app.get('trust proxy'),1);
 const server=app.listen(0,'127.0.0.1');
 await new Promise((ok,fail)=>{server.once('listening',ok);server.once('error',fail);});
 try {
   const base='http://127.0.0.1:'+server.address().port;
   const health=await fetch(base+'/health');
   assert.equal(health.status,503);assert.match(health.headers.get('x-robots-tag'),/noindex/);
   assert.equal((await fetch(base+'/api/health')).status,503);
   const opts={method:'POST',headers:{'Content-Type':'application/json'},body:'{}'};
   assert.equal((await fetch(base+'/api/auth/login',opts)).status,403);
   assert.equal((await fetch(base+'/api/auth/login',{...opts,headers:{...opts.headers,Origin:'https://elsewhere.invalid'}})).status,403);
   assert.equal((await fetch(base+'/api/auth/login',{...opts,headers:{...opts.headers,Origin:'https://iot.example.invalid'}})).status,400);
   assert.equal((await fetch(base+'/api/devices')).status,401);
   assert.equal((await fetch(base+'/missing-page')).status,404);
 } finally {server.closeAllConnections();server.close();}
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:new URL('../',import.meta.url),env:base,encoding:'utf8',timeout:20000});
 assert.equal(result.status,0,result.stderr?.slice(0,600));
});
