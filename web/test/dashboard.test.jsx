// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App, useHistory } from '../src/dashboard.jsx';

configure({asyncUtilTimeout:5000});
class Stream extends EventTarget {
  static latest;
  constructor() {
    super();
    Stream.latest = this;
  }
  open() { this.onopen?.(); }
  down() { this.onerror?.(); }
  emit(type, payload) {
    const event = new MessageEvent(type, {data: JSON.stringify(payload)});
    if(type === 'message') this.onmessage?.(event);
    else this.dispatchEvent(event);
  }
  close = vi.fn();
}
const sample = (i, id='room-a') => ({ _id: String(i), deviceId:id, ts:new Date(1700000000000+i*1000).toISOString(), temperature:20+i, humidity:40 });
const device = { _id:'room-a', name:'Phòng A', protocolVersion:2, controlReady:true, sensorReady:true, online:true, sensorState:'ok', lastSeen:'2026-12-26T00:00:00Z', telemetry:{temperature:21,humidity:40,led:false} };
const user = {username:'tester',role:'operator', permissions:['device:read','device:command']};
const response = (body, status=200) => ({ok:status<400,status,json:async()=>body});
let requests, lists, history, commandList, auth;
const count = str => requests.filter(r=>r.url.includes(str)).length;
beforeEach(() => {
  requests=[]; lists=[device]; history=[sample(1)]; commandList=[]; auth=user;
  vi.stubGlobal('EventSource', Stream);
  vi.stubGlobal('fetch',vi.fn(async(url,opts)=>{
    requests.push({url,opts});
    if(url==='/api/devices') return response(lists);
    if(url.includes('/telemetry?')) return response(history);
    if(url.includes('/commands')) return response(commandList);
    if(url==='/api/alerts') return response([]);
    if(url==='/api/auth/me') return response(auth, auth ? 200 : 401);
    throw Error('unexpected fixture '+url);
  }));
});
afterEach(() => {cleanup();vi.unstubAllGlobals();vi.restoreAllMocks()});
it('initial load and many heartbeats make only one history fetch and merge each SSE sample once', async()=>{
  render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  await screen.findByText(/Lịch sử 1 mẫu/);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Bật Đèn LED'}).disabled).toBe(false));
  act(()=>{
    for(let i=0;i<10;i++) Stream.latest.emit('message',{...device,lastSeen:new Date(1700000010000+i).toISOString()});
    Stream.latest.emit('telemetry',sample(3));
    Stream.latest.emit('telemetry',sample(2));
    Stream.latest.emit('telemetry',sample(3));
  });
  expect(screen.getByText(/Lịch sử 3 mẫu/)).toBeTruthy();
  expect(count('/telemetry?')).toBe(1);
  expect(count('/commands')).toBe(1);
  act(()=>Stream.latest.emit('message',{...device,sensorState:'error'}));
  expect(screen.getByText('Lỗi cảm biến')).toBeTruthy();
  expect(screen.queryByText('21.0°C')).toBeNull();
  expect(screen.getByText('Trực tuyến')).toBeTruthy();
});
it('SSE down disables actuation and reconnect refreshes missed history, then closes on unmount', async()=>{
  const view=render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  await screen.findByText(/Lịch sử 1 mẫu/);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Bật Đèn LED'}).disabled).toBe(false));
  act(()=>Stream.latest.down());
  expect(screen.getByText('Chưa xác minh')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Bật Đèn LED'}).disabled).toBe(true);
  history=[sample(1),sample(2)];
  await act(async()=>{Stream.latest.open();});
  await screen.findByText(/Lịch sử 2 mẫu/);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Bật Đèn LED'}).disabled).toBe(false));
  expect(count('/telemetry?')).toBe(2);
  view.unmount();
  expect(Stream.latest.close).toHaveBeenCalledOnce();
});
it('pending command disables target; timeout displays unknown outcome without changing state', async()=>{
  render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  await screen.findByText(/Lịch sử 1 mẫu/);
  const c={_id:'cmd-a',createdAt:'2026-12-26T00:00:00Z',deviceId:'room-a',target:'led',state:true,status:'pending',attempts:1};
  act(()=>Stream.latest.emit('command',c));
  expect(screen.getByRole('button',{name:'Bật Đèn LED'}).disabled).toBe(true);
  act(()=>Stream.latest.emit('command',{...c,status:'timeout'}));
  expect(screen.getByText(/chưa rõ kết quả/)).toBeTruthy();
  expect(screen.getByRole('button',{name:'Bật Đèn LED'}).getAttribute('aria-pressed')).toBe('false');
  expect(requests.filter(r=>r.opts.method==='POST')).toHaveLength(0);
});
it('legacy equipment is monitor-only', async()=>{
  lists=[{...device,protocolVersion:1}];
  render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  await screen.findByText(/chỉ giám sát/);
  expect(screen.queryByRole('button',{name:'Bật Đèn LED'})).toBeNull();
});
it('switching id/range aborts stale fetch and ignores a late response', async()=>{
  const reads=[];
  vi.stubGlobal('fetch',vi.fn((url,opts)=>new Promise(resolve=>reads.push({url,opts,resolve}))));
  function Probe({id,minutes}) {
    const h=useHistory(id,[],1,minutes);
    return <div>{h.rows.map(r=>r._id).join(',') || 'empty'}</div>;
  }
  const view=render(<Probe id="a" minutes={null}/>);
  view.rerender(<Probe id="b" minutes={null}/>);
  expect(reads[0].opts.signal.aborted).toBe(true);
  await act(async()=>reads[1].resolve(response([sample(7,'b')])));
  await act(async()=>reads[0].resolve(response([sample(99,'a')])));
  expect(screen.getByText('7')).toBeTruthy();
  expect(screen.queryByText('99')).toBeNull();
  view.rerender(<Probe id="b" minutes={60}/>);
  expect(reads[1].opts.signal.aborted).toBe(true);
  expect(reads[2].url).toContain('minutes=60');
});
it('malformed SSE cannot crash dashboard and slow snapshot cannot discard newer device event',async()=>{
  let snapshot;
  vi.mocked(fetch).mockImplementationOnce(()=>new Promise(resolve=>{snapshot=resolve}));
  render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  act(()=>{
    Stream.latest.onmessage(new MessageEvent('message',{data:'not json'}));
    Stream.latest.emit('message',{...device,name:'Mới nhất'});
  });
  await act(async()=>snapshot(response([device])));
  expect(await screen.findByRole('heading',{name:'Mới nhất'})).toBeTruthy();
});

it('fresh heartbeat alone cannot enable controls when actuator state is stale', async()=>{
  render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  await screen.findByText(/Lịch sử 1 mẫu/);
  act(()=>Stream.latest.emit('message',{...device,controlReady:false}));
  expect(screen.getByRole('button',{name:'Bật Đèn LED'}).disabled).toBe(true);
  expect(screen.getByText(/Chưa xác nhận trạng thái đầu ra/)).toBeTruthy();
});

it('does not show a previous temperature as current when only a heartbeat is fresh', async()=>{
  render(<App me={user} onLogout={vi.fn()}/>);
  await act(async()=>{Stream.latest.open();});
  await screen.findByText('21.0°C');
  act(()=>Stream.latest.emit('message',{...device,sensorReady:false}));
  expect(screen.queryByText('21.0°C')).toBeNull();
  expect(screen.getByText('Chưa có dữ liệu cảm biến trực tiếp')).toBeTruthy();
});
