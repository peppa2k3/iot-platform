import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
const hex=()=>randomBytes(32).toString('hex');
Object.assign(process.env,{REAL_DEPLOYMENT:'false',MQTT_URL:'mqtt://localhost',MQTT_PASSWORD:hex(),MONGO_PASSWORD:hex(),JWT_SECRET:hex(),
  IOT_PROVISION_URL:'http://provisioner:8091',IOT_PROVISION_TOKEN:hex(),IOT_CA_PATH:'/run/iot/ca.crt'});
const p=await import('../src/provisioner.js');
const headers={'Content-Type':'application/json'};
const response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers});
test('registry mutation is fail closed before write, does not retry ambiguous operation and refuses stale/invalid inventory',async(t)=>{
  const calls=[];
  let state=[{id:'board-one',enabled:true}];
  let loseReply=false,brokenRead=false;
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    if(opts.method==='GET'){calls.push('GET');return response({devices:brokenRead?[{id:'backend',enabled:true}]:state});}
    calls.push('POST');assert.equal(p.isEnrolledDevice('board-one'),false);
    const {id,op}=JSON.parse(opts.body);
    if(op==='rotate'&&loseReply)throw new Error('network interrupted after request');
    state=state.map(x=>x.id===id?{...x,enabled:op!=='revoke'}:x);
    return response({device:{id,enabled:op!=='revoke'},...(op==='rotate'?{password:hex()}:{})});
  });
  assert.equal(await p.refreshRegistry(),true);assert.ok(p.isEnrolledDevice('board-one'));
  await assert.rejects(p.mutateCredential('add','board-one'),e=>e.status===409);
  assert.deepEqual(calls,['GET']);
  await assert.rejects(p.mutateCredential('rotate','board-one',{before:async()=>{calls.push('reset');throw new Error('DB unavailable');}}));
  assert.deepEqual(calls,['GET','reset','GET']);assert.ok(p.isEnrolledDevice('board-one'));
  loseReply=true;
  await assert.rejects(p.mutateCredential('rotate','board-one',{before:async()=>{calls.push('reset');assert.equal(p.registryReady(),false);}}),e=>e.status===503);
  assert.deepEqual(calls,['GET','reset','GET','reset','POST','GET']); // exactly one write, read-only reconciliation
  loseReply=false;
  const result=await p.mutateCredential('revoke','board-one',{before:async()=>{calls.push('reset');},after:async()=>calls.push('audit')});
  assert.equal(result.device.enabled,false);assert.equal(p.isEnrolledDevice('board-one'),false);
  assert.equal(p.enrollmentFor('board-one'),'revoked');
  brokenRead=true;
  assert.equal(await p.refreshRegistry(),false);assert.equal(p.registryReady(),false);assert.deepEqual(p.registryDevices(),[]);
  await assert.rejects(p.mutateCredential('rotate','board-one'),e=>e.status===503);
});
