// @vitest-environment jsdom
import {it,expect,afterEach,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {alertGroups,auditRows} from '../src/activity.jsx';
import {Alerts} from '../src/manage.jsx';
import {MediaPanel} from '../src/media.jsx';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('only folds resolved outages on the same device inside 24 hours',()=>{
  const now=Date.now();
  const one={deviceId:'a',type:'offline',open:false,openedAt:new Date(now-5000).toISOString()};
  const groups=alertGroups([{...one,open:true},one,{...one,deviceId:'b'},{...one,type:'temp_high'},
    {...one,ackedBy:'operator'},{...one,openedAt:new Date(now-86400000).toISOString()}],now);
  expect(groups.map(g=>g.length)).toEqual([1,2,1,1,1]);
  expect(groups[1][1].ackedBy).toBe('operator');
});

it('never combines unrelated commands or invents a duration for a truncated pair',()=>{
  const start={subject:'a',actor:'owner',target:'audio.testTone',commandId:'1',at:'2026-01-01T00:00:00Z',action:'command.accept'};
  const end={...start,at:'2026-01-01T00:00:04Z',action:'command.failed'};
  const rows=auditRows([end,{...end,commandId:'2'},{...start,subject:'b'},start,{...start,commandId:undefined}]);
  expect(rows.map(r=>r.status)).toEqual(['Thất bại · 4 giây','Thất bại','Đã tiếp nhận','Đã tiếp nhận']);
  expect(rows[0].event).toBe('Thử loa');
});

it('acknowledges a single occurrence inside a group',async()=>{
  const entries=['one','two'].map(_id=>({_id,deviceId:'a',type:'offline',openedAt:new Date().toISOString(),open:false}));
  const post=[];
  vi.stubGlobal('fetch',async(url,opts)=>{
    if(opts.method==='POST')post.push(url);
    return {ok:true,json:async()=>entries};
  });
  render(<Alerts version={0} canAck names={{}} onCount={vi.fn()}/>);
  fireEvent.click(await screen.findByText('Đã xem 0/2'));
  fireEvent.click(screen.getAllByText('Đánh dấu đã xem')[1]);
  await waitFor(()=>expect(post).toEqual(['/api/alerts/two/ack']));
});

it('drop upload preserves the original file and displays exact size',async()=>{
  const file=new File(['hello'],'thử nghiệm.bin');
  const sent=[];
  vi.stubGlobal('fetch',async(url,opts)=>{
    if(opts.method==='POST')sent.push(opts.body);
    return {ok:true,json:async()=>opts.method==='POST'?{id:'id'}:[]};
  });
  render(<MediaPanel devices={[]} commands={{}} live/>);
  fireEvent.drop(screen.getByText('Chọn tệp'),{dataTransfer:{files:[file]}});
  await screen.findByText('thử nghiệm.bin · 5 byte');
  expect(sent).toEqual([file]);
});
