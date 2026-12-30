import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
// No DB, broker, or device. Populate config only for importing the model.
Object.assign(process.env,{MONGO_URL:'mongodb://unopened.invalid/test',JWT_SECRET:'fixture-not-used-by-tests'.repeat(2),MQTT_URL:'mqtt://unopened.invalid',MQTT_PASSWORD:'unused-fixture'});
const {Command,ackOutcome,nextStep,envelope,publicCommand,ACK_TIMEOUT_MS,MAX_ATTEMPTS,COMMAND_TTL_MS}=await import('../src/commands.js');
const now=Date.now(),epoch='current';
const c={_id:randomUUID(),bootId:randomUUID(),brokerEpoch:epoch,target:'led',state:true,createdAt:new Date(now),sentAt:new Date(now),expiresAt:new Date(now+COMMAND_TTL_MS),attempts:1};
test('all retries keep identical immutable wire id/session/expiry',()=>{
  assert.deepEqual(envelope(c),envelope({...c,attempts:2,sentAt:new Date(now+4000)}));
  assert.equal(envelope(c).expiresAt,c.expiresAt.toISOString());assert.equal(envelope(c).protocolVersion,2);
  assert.equal('brokerEpoch' in publicCommand(c),false);
});
test('first retry only after ACK window, capped and not during disconnect',()=>{
  assert.equal(nextStep(c,now+ACK_TIMEOUT_MS-1,true,epoch),'wait');
  assert.equal(nextStep(c,now+ACK_TIMEOUT_MS,true,epoch),'retry');
  assert.equal(nextStep(c,now+ACK_TIMEOUT_MS,false,epoch),'wait');
  assert.equal(nextStep(c,now+ACK_TIMEOUT_MS,true,'replacement'),'wait');
  assert.equal(nextStep({...c,attempts:MAX_ATTEMPTS},now+ACK_TIMEOUT_MS,true,epoch),'wait');
});
test('wall clock deadline wins while disconnected and at exact equality; older unsafe format never gets resent',()=>{
  assert.equal(nextStep(c,now+COMMAND_TTL_MS,false,null),'expired');
  assert.equal(nextStep({...c,attempts:3},now+COMMAND_TTL_MS,true,epoch),'timeout');
  assert.equal(nextStep({...c,bootId:null},now,true,epoch),'interrupted');
});
test('single-shot tasks lock target until expiry and never get automatic application retries',()=>{
  for(const target of ['wake','shutdown','lock','app:dashboard']){
    assert.equal(nextStep({...c,target},now+ACK_TIMEOUT_MS,true,epoch),'wait');
    assert.equal(nextStep({...c,target},now+COMMAND_TTL_MS,false,null),'timeout');
  }
});

test('distinguishes physical state mismatch, unknown journal outcome and confirmed action',()=>{
  assert.deepEqual(ackOutcome(c,{ok:true,state:true}),{status:'acked'});
  assert.deepEqual(ackOutcome(c,{ok:true}),{status:'failed',error:'state_mismatch'});
  assert.deepEqual(ackOutcome(c,{ok:false,error:'outcome_unknown'}),{status:'interrupted',error:'outcome_unknown'});
  assert.deepEqual(ackOutcome({...c,target:'wake'},{ok:true}),{status:'acked'});
});

test('v3 preserves empty tone params from Mongoose to MQTT and validates the ACK',async()=>{
  const {completion}=await import('../src/profiles.js');
  const tone=new Command({...c,protocolVersion:3,target:'audio',action:'audio.testTone',params:{}}).toObject();
  const packet=JSON.parse(JSON.stringify(envelope(tone)));
  assert.deepEqual(packet.params,{});
  assert.equal(Object.keys(packet).length,7);
  const legacy={...tone,params:undefined};
  assert.deepEqual(envelope(legacy).params,{});
  assert.equal(completion(legacy,{phase:"completed",result:{played:true}}).status,"acked");
  assert.equal(completion(tone,{phase:'completed',result:{played:true}}).status,'acked');
  const loop=new Command({...c,protocolVersion:3,target:'audio',action:'audio.loopback',params:{durationMs:3000}}).toObject();
  assert.deepEqual(envelope(loop).params,{durationMs:3000});
});
