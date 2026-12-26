import { describe, expect, it } from 'vitest';
import { chartModel, chartPoints, fleetFilter, mergeCommands, mergeHistory } from '../src/live.js';
const sample = i => ({ _id: String(i).padStart(4,'0'), ts: new Date(1700000000000+i*1000).toISOString(), temperature: 20+i/100, humidity: 40 });
describe('live buffers', () => {
  it('deduplicates duplicated and out-of-order SSE/history rows, preserves actual timestamps and caps newest 500', () => {
    const base = Array.from({ length: 501 }, (_, i) => sample(i));
    const rows = mergeHistory(base, [sample(0), sample(502), sample(500), sample(501), { ...sample(503), temperature: null }]);
    expect(rows).toHaveLength(500);
    expect(rows[0]._id).toBe('0003');
    expect(rows.at(-1)._id).toBe('0502');
  });
  it('filters history by range and rejects invalid numeric/time values', () => {
    const rows = mergeHistory([sample(0), sample(1), { ...sample(2), ts: 'not-time' }], [sample(2)], 500, Date.parse(sample(1).ts));
    expect(rows.map(r=>r._id)).toEqual(['0001','0002']);
    expect(chartPoints(rows, 'temperature')).not.toContain('NaN');
  });
  it('does not overwrite command terminal status with slower GET/POST data', () => {
    const cmd = {_id:'c', createdAt:sample(0).ts, status:'pending', attempts:2};
    const ack = {...cmd,status:'acked'};
    expect(mergeCommands([ack], [{...cmd,attempts:1}])).toEqual([ack]);
    expect(mergeCommands([cmd], [{...cmd,attempts:1}])).toEqual([cmd]);
  });
});

it('chart splits missing periods, scales flat readings and reports true sample statistics', () => {
  const rows=[sample(0),sample(1),sample(65)].map(r=>({...r,temperature:20}));
  const model=chartModel(rows,'temperature');
  expect(model.groups.map(g=>g.length)).toEqual([2,1]);
  expect(model.average).toBe(20);
  expect(model.hi).toBeGreaterThan(model.lo);
  expect(model.groups.flat(2).every(Number.isFinite)).toBe(true);
});
it('disconnected fleet cannot be mistaken for offline status; search ignores Vietnamese accents', () => {
  const rows=[{name:'Điều hòa',online:false,_id:'a'}];
  expect(fleetFilter(rows,{search:'dieu hoa'})).toEqual(rows);
  expect(fleetFilter(rows,{health:'offline',live:false})).toEqual([]);
});

it('pending enrollment is not an offline failure, and searchable groups use Vietnamese normalization',()=>{
 const pending={_id:'new-board',online:false,lifecycle:'pending',group:'Điện tầng 2'};
 const offline={_id:'old-board',online:false,lifecycle:'offline'};
 expect(fleetFilter([pending,offline],{health:'offline'})).toEqual([offline]);
 expect(fleetFilter([pending,offline],{health:'pending'})).toEqual([pending]);
 expect(fleetFilter([pending,offline],{search:'dien tang 2'})).toEqual([pending]);
});
