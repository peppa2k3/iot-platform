import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePacket,publicDevice } from '../../backend/src/protocol.js';
import { acceptsReport,compatibility,completion } from '../../backend/src/profiles.js';

const lines=readFileSync(0,'utf8').trim().split('\n');
function read(kind){
  const raw=Buffer.from(lines.shift());
  const packet=parsePacket('iot/esp-test/'+kind,raw,false);
  assert.ok(packet,String(raw));
  return packet.data;
}
const order=JSON.parse(lines[0]).manifest.capabilities;
const status=read('status'),will=read('status');
assert.equal(will.online,false);
assert.equal(status.online,true);
assert.equal(status.bootId,will.bootId);
const {board,profile,capabilities}=status.manifest;
const actions=capabilities.filter(a=>!a.endsWith('.read')&&!a.endsWith('.health'));
const d={...status,binding:{board,profile,actions},presenceEpoch:'test',reportEpoch:'test',lastReportAt:500,lastSeen:500};
assert.equal(compatibility(d),'matched');
for(const expected of ['unknown','ok','error']){
  const report=read('telemetry');
  assert.equal(report.bootId,d.bootId);
  assert.ok(acceptsReport(d,report));
  if(profile==='environment.v1'){
    assert.equal(report.sensorState,expected);
    assert.equal('temperature' in report,expected==='ok');
  }
  if(expected==='ok'){
    d.telemetry=report;
    assert.deepEqual(publicDevice(d,'test',501,20000).availableActions,actions);
  }
}
for(const action of order.filter(a=>actions.includes(a)))for(let n=0;n<2;n++){
  for(const phase of ['accepted','running','failed','completed']){
    const ack=read('ack');
    assert.equal(ack.action,action);
    assert.equal(ack.phase,phase);
    assert.equal(ack.bootId,d.bootId);
    if(phase==='completed')assert.equal(completion({params:{}},ack).status,'acked');
  }
}
assert.equal(lines.length,0);
console.log('PASS v3',board,profile,actions.join(', '));
