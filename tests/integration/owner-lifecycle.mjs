/* Real TLS provisioning regression. Run only on the isolated CI stack. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID, randomBytes, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
const env=process.env;
assert.equal(env.TEST_API_URL,'https://localhost:18443');
assert.equal(env.TEST_MQTT_URL,'mqtts://localhost:18883');
assert.match(env.COMPOSE_PROJECT_NAME,/^iotci-[a-z0-9-]+$/);
const { connectAsync }=createRequire(new URL('../../backend/package.json',import.meta.url))('mqtt');
const { chromium }=createRequire(new URL('../../web/package.json',import.meta.url))('@playwright/test');
const root=env.TEST_API_URL;
const path='/api/owner/devices';
const id='owner-ci-01', id2='owner-ci-02';
let owner;
async function request(url,{method='GET',body,cookie=owner,expected=200,origin=root}={}) {
  const r=await fetch(root+url,{method,headers:{...(cookie?{cookie}:{}),...(method!=='GET'?{origin,'content-type':'application/json'}:{})},...(method!=='GET'?{body:JSON.stringify(body??{})}:{}),signal:AbortSignal.timeout(65000)});
  assert.equal(r.status,expected,`${method} ${url} status ${r.status}`);
  return r;
}
async function login(username,password){
  const r=await request('/api/auth/login',{cookie:null,method:'POST',body:{username,password}});
  return r.headers.get('set-cookie').split(';')[0];
}
const list=async()=> (await (await request(path)).json()).devices;
const item=async(deviceId)=> (await list()).find(d=>d.deviceId===deviceId);
const wait=async(fn,label,ms=25000)=>{
  const end=Date.now()+ms;
  for(;;){if(await fn())return;if(Date.now()>end)throw Error('timeout: '+label);await sleep(250);}
};
let ca;
async function mqtt(credentials) {
  return connectAsync(env.TEST_MQTT_URL,{ca,servername:'iot.techreview.io.vn',rejectUnauthorized:true,clean:true,reconnectPeriod:0,connectTimeout:5000,username:credentials.username,password:credentials.password,protocolVersion:4});
}
const clients=new Set();
async function connect(credentials) {const c=await mqtt(credentials);clients.add(c);return c;}
async function report(c,deviceId,session=randomUUID()) {
  await c.publishAsync(`iot/${deviceId}/status`,JSON.stringify({online:true,protocolVersion:2,bootId:session,sensorState:'ok'}),{qos:1,retain:true});
  await c.publishAsync(`iot/${deviceId}/telemetry`,JSON.stringify({protocolVersion:2,bootId:session,sensorState:'ok',temperature:25,humidity:52,led:false,rssi:-52}),{qos:1});
  return session;
}
function credential(r,expectedId){
  assert.equal(r.credentials.username,expectedId);
  assert.ok(typeof r.credentials.password==='string'&&r.credentials.password.length>=24,'strong one-time device credential');
  return r.credentials;
}
const browser=await chromium.launch({headless:true,...(env.CHROMIUM_PATH?{executablePath:env.CHROMIUM_PATH}:{})});
try {
  owner=await login('iot-admin',env.TEST_ADMIN_PASSWORD);
  await request(path,{cookie:null,expected:401});
  const roleCookies={};
  const rolePasswords={};
  for(const role of ['viewer','operator']){
    const username='owner-test-'+role,password=randomBytes(24).toString('hex');
    await request('/api/owner/users',{method:'POST',expected:201,body:{username,password,role}});
    rolePasswords[role]=password;
    const cookie=await login(username,password);
    roleCookies[role]=cookie;
    await request('/api/owner/users',{cookie,expected:403});
    await request(path,{cookie,expected:403});
    await request(path,{cookie,method:'POST',expected:403,body:{deviceId:'unauthorized-ci'}});
    await request('/api/owner/ca',{cookie,expected:403});
    await request('/api/owner/onboarding',{cookie,expected:403});
  }
  await request('/api/owner/users',{method:'POST',expected:400,body:{username:'second-admin-ci',password:randomBytes(24).toString('hex'),role:'admin'}});
  await request(path,{method:'POST',origin:'https://invalid-ci.example',expected:403,body:{deviceId:id}});
  assert.equal((await(await request(path)).json()).managementAvailable,true);
  const onboarding=await(await request('/api/owner/onboarding')).json();
  assert.equal(onboarding.maxDevices,16);
  assert.equal(onboarding.host,'iot.techreview.io.vn');
  assert.equal(onboarding.port,8883);
  assert.equal(onboarding.caDownloadUrl,'/api/owner/ca');
  ca=Buffer.from(await(await request('/api/owner/ca')).text());
  assert.ok(ca.toString().startsWith('-----BEGIN CERTIFICATE-----'));
  assert.ok(!ca.toString().includes('PRIVATE KEY'));
  const fingerprint=new X509Certificate(ca).fingerprint256.replaceAll(':','').toLowerCase();
  assert.equal(onboarding.caFingerprint.replaceAll(':','').replace(/^sha256/i,'').toLowerCase(),fingerprint);
  const legacy=await connect({username:'legacy-ci-01',password:env.TEST_LEGACY_PASSWORD});
  await report(legacy,'legacy-ci-01');
  await wait(async()=> (await item('legacy-ci-01'))?.online,'preserved legacy $7$ credential');
  // First enroll through the real browser, not a mock.
  const context=await browser.newContext({ignoreHTTPSErrors:true});
  const page=await context.newPage();
  await page.goto(root);
  await page.getByPlaceholder('Tài khoản',{exact:true}).fill('iot-admin');
  await page.getByPlaceholder('Mật khẩu',{exact:true}).fill(env.TEST_ADMIN_PASSWORD);
  await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();
  await page.getByRole('heading',{name:'Trạm điều khiển IoT'}).waitFor({timeout:30000});
  await page.getByRole('button',{name:'Quản lý thiết bị',exact:true}).click();
  const enrollForm=page.getByRole('form',{name:'Đăng ký thiết bị'});
  await enrollForm.getByLabel('Mã thiết bị',{exact:true}).fill(id);
  await enrollForm.getByLabel('Tên hiển thị',{exact:true}).fill('CI fixture');
  await enrollForm.getByLabel('Khu vực',{exact:true}).fill('CI room');
  await enrollForm.getByLabel('Nhóm',{exact:true}).fill('CI group');
  const created=page.waitForResponse(r=>r.url()===root+path&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Đăng ký',exact:true}).click();
  const createResponse=await created;
  assert.ok(createResponse.ok(),'browser registration response');
  const first=credential(await createResponse.json(),id);
  const secretField=page.getByLabel('Mật khẩu MQTT (chỉ hiển thị một lần)',{exact:true});
  assert.ok((await secretField.inputValue())===first.password,'browser one-time credential matches broker response');
  await page.getByRole('button',{name:'Đã lưu an toàn',exact:true}).click();
  await secretField.waitFor({state:'detached'});
  // Secrets must not appear in inventory or DOM after dismissal.
  assert.ok(!JSON.stringify(await list()).includes(first.password));
  assert.ok(!(await page.locator('body').innerText()).includes(first.password));
  await request(path,{method:'POST',expected:400,body:{deviceId:'invalid/id'}});
  await request(path,{method:'POST',expected:409,body:{deviceId:id}});
  const secondResponse=await request(path,{method:'POST',expected:201,body:{deviceId:id2,name:'CI second'}});
  const second=credential(await secondResponse.json(),id2);
  assert.ok(first.password!==second.password,'unique credential per identity');
  const a=await connect(first), b=await connect(second);
  const session=await report(a,id); await report(b,id2);
  await wait(async()=> (await item(id))?.online,'owner-enrolled observed telemetry');
  await wait(async()=> (await(await request('/api/devices')).json()).some(d=>d._id===id&&d.controlReady),'fresh reported capabilities');
  await a.subscribeAsync(`iot/${id}/cmd`,{qos:1});
  const commands=[];
  a.on('message',(_topic,payload)=>commands.push(JSON.parse(payload)));
  const cmd=await(await request('/api/devices/'+id+'/commands',{method:'POST',expected:202,body:{target:'led',state:true}})).json();
  await wait(()=>commands.some(c=>c.id===cmd._id),'synthetic LED command delivered');
  const delivered=commands.find(c=>c.id===cmd._id);
  assert.equal(delivered.bootId,session);
  await a.publishAsync(`iot/${id}/ack`,JSON.stringify({id:cmd._id,bootId:session,ok:true,state:true}),{qos:1});
  await wait(async()=> (await(await request('/api/devices/'+id+'/commands')).json()).some(c=>c._id===cmd._id&&c.status==='acked'),'synthetic LED ack persisted');
  // Credential ACL isolation, only synthetic identities in a disposable broker.
  await a.publishAsync('iot/owner-ci-02/status',JSON.stringify({online:false,protocolVersion:2,bootId:randomUUID()}),{qos:1});
  await sleep(300);
  assert.equal((await item(id2)).online,true);
  await request(path+'/'+id,{method:'PATCH',body:{name:'Updated CI name',location:'CI floor',group:'CI group 2'}});
  assert.equal((await item(id)).name,'Updated CI name');
  const closeA=new Promise(resolve=>a.once('close',resolve));
  const card=page.getByRole('region',{name:id,exact:true});
  await card.getByRole('button',{name:'Đổi mật khẩu',exact:true}).click();
  const rotateResponse=page.waitForResponse(r=>r.url()===root+path+'/'+id+'/rotate'&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Xác nhận đổi mật khẩu',exact:true}).click();
  const rotated=credential(await(await rotateResponse).json(),id);
  assert.ok((await secretField.inputValue())===rotated.password,'browser rotation credential matches response');
  await page.getByRole('button',{name:'Đã lưu an toàn',exact:true}).click();
  await secretField.waitFor({state:'detached'});
  assert.ok(rotated.password!==first.password,'rotation changes credential');
  await Promise.race([closeA,sleep(12000).then(()=>{if(a.connected)throw Error('rotation did not disconnect old device')})]);
  await assert.rejects(mqtt(first));
  const fresh=await connect(rotated);
  await report(fresh,id);
  await wait(async()=> (await item(id))?.online,'rotated credential report');
  assert.ok(!JSON.stringify(await list()).includes(rotated.password));
  assert.equal(b.connected,true,'rotation must not disrupt other device');
  const closeFresh=new Promise(resolve=>fresh.once('close',resolve));
  await card.getByRole('button',{name:'Thu hồi',exact:true}).click();
  const revokeResponse=page.waitForResponse(r=>r.url()===root+path+'/'+id+'/revoke'&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Xác nhận thu hồi',exact:true}).click();
  assert.ok((await revokeResponse).ok(),'browser revoke succeeds');
  await context.close();
  await Promise.race([closeFresh,sleep(12000).then(()=>{if(fresh.connected)throw Error('revocation did not disconnect device')})]);
  await assert.rejects(mqtt(rotated));
  await wait(async()=> (await item(id))?.enrollment==='revoked','revocation persisted');
  assert.ok(!(await item(id)).online,'revocation must invalidate link');
  await request('/api/devices/'+id+'/commands',{method:'POST',expected:404,body:{target:'led',state:false}});
  assert.equal(b.connected,true,'revocation must not disrupt other device');
  // Stop the physical-simulator clients before broker restart. Valid second
  // credential and inactive first identity survive with persistent storage.
  await b.endAsync();
  await legacy.endAsync();
  execFileSync('docker',['compose','restart','mosquitto','api'],{stdio:'ignore'});
  await wait(async()=>{try{return (await fetch(root+'/api/health',{signal:AbortSignal.timeout(2000)})).ok}catch{return false}},'stack restart ready',90000);
  await assert.rejects(mqtt(rotated));
  const after=await connect(second);
  await report(after,id2);
  await wait(async()=> (await item(id2))?.online,'valid enrolled credential reconnect');
  assert.equal((await item(id)).enrollment,'revoked');
  assert.equal((await item(id)).name,'Updated CI name');
  assert.ok(!JSON.stringify(await list()).includes(second.password));
  // Owner may reset a user password, change role and revoke sessions.
  const reset=randomBytes(24).toString('hex');
  await request('/api/owner/users/owner-test-viewer/password',{method:'POST',body:{password:reset}});
  await request('/api/auth/me',{cookie:roleCookies.viewer,expected:401});
  await request('/api/auth/login',{cookie:null,method:'POST',expected:401,body:{username:'owner-test-viewer',password:rolePasswords.viewer}});
  const viewerCookie=await login('owner-test-viewer',reset);
  await request('/api/owner/users/owner-test-viewer',{method:'PATCH',body:{role:'operator',active:false}});
  await request('/api/auth/me',{cookie:viewerCookie,expected:401});
  await request('/api/auth/login',{cookie:null,method:'POST',expected:401,body:{username:'owner-test-viewer',password:reset}});
  const newOwnerPassword=randomBytes(24).toString('hex');
  await request('/api/owner/password',{method:'POST',expected:204,body:{currentPassword:env.TEST_ADMIN_PASSWORD,newPassword:newOwnerPassword}});
  await request('/api/auth/me',{expected:401});
  await request('/api/auth/login',{cookie:null,method:'POST',expected:401,body:{username:'iot-admin',password:env.TEST_ADMIN_PASSWORD}});
  owner=await login('iot-admin',newOwnerPassword);
  await after.endAsync();
  execFileSync('docker',['compose','restart','api'],{stdio:'ignore'});
  await wait(async()=>{try{return (await fetch(root+'/api/health',{signal:AbortSignal.timeout(2000)})).ok}catch{return false}},'API restarted after owner password change',90000);
  await request('/api/auth/login',{cookie:null,method:'POST',expected:401,body:{username:'iot-admin',password:env.TEST_ADMIN_PASSWORD}});
  owner=await login('iot-admin',newOwnerPassword);
  assert.equal((await item(id)).enrollment,'revoked');
  console.log('PASS: user reset, role/active change, token revocation and owner password persistence after restart');
  console.log('PASS: real owner browser enrollment, TLS, owner-only authorization, independent credentials, ACL, metadata, rotation/revocation disconnect and persistence');
} finally {
  await Promise.allSettled([...clients].map(c=>c.endAsync(true)));
  await browser.close();
}
