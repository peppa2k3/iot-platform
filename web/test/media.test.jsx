// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MediaPanel} from '../src/media.jsx';
import {encodeWav,RATE,MAX_BYTES} from '../src/wav.js';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('converts 10s mono to exact PCM16 LE header and refuses overlong clips',()=>{
  const samples=new Float32Array(RATE*10);
  samples[0]=-2;samples[1]=1;
  const data=new DataView(encodeWav(samples));
  expect(data.byteLength).toBe(MAX_BYTES);
  expect(data.getUint32(24,true)).toBe(RATE);
  expect(data.getUint32(40,true)).toBe(320000);
  expect(data.getInt16(44,true)).toBe(-32767);
  expect(data.getInt16(46,true)).toBe(32767);
  expect(()=>encodeWav(new Float32Array(160001))).toThrow();
});
it('selects the capture by command ID and relays only the chosen WAV to the chosen speaker',async()=>{
  const list=[],sent=[];
  const item={id:'recorded',name:'mic.wav',kind:'wav',commandId:'one',source:'esp-a',bytes:160044};
  const devices=['esp-a','esp-b'].map(_id=>({_id,deviceType:'audio',bootId:_id+'-boot',online:true,reportReady:true,
    actions:['audio.capture','audio.play'],availableActions:['audio.capture','audio.play'],telemetry:{volume:25}}));
  const job={_id:'one',deviceId:'esp-a',action:'audio.capture',status:'pending',expiresAt:new Date(Date.now()+60000)};
  vi.stubGlobal('fetch',vi.fn(async(url,options={})=>{
    if(options.method==='POST'){
      sent.push([url,JSON.parse(options.body)]);
      return {ok:true,json:async()=>sent.length===1?job:{...job,_id:'two',deviceId:'esp-b',action:'audio.play'}};
    }
    if(url==='/api/media')return {ok:true,json:async()=>list.slice()};
    return {ok:true,arrayBuffer:async()=>new ArrayBuffer(44)};
  }));
  URL.createObjectURL=vi.fn(()=> 'blob:test');URL.revokeObjectURL=vi.fn();
  const panel=(commands={},live=true)=><MediaPanel devices={devices} commands={commands} live={live}/>;
  const view=render(panel());
  const play=()=>screen.getByText('Phát trên loa S3');
  expect(play().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Thiết bị nguồn'),{target:{value:'esp-a'}});
  fireEvent.click(screen.getByText('Yêu cầu thu 5 giây'));
  await screen.findByText(/Trong 15 giây/);
  expect(sent[0]).toEqual(['/api/devices/esp-a/commands',expect.objectContaining({action:'audio.capture',params:{}})]);
  list.push({...item,id:'other',kind:'file',name:'other.bin',commandId:'x'},item);
  const commands={'esp-a':[{...job,status:'acked'}]};
  view.rerender(panel(commands));
  await screen.findByText('Tải về máy');
  fireEvent.change(screen.getByLabelText('Thiết bị đích'),{target:{value:'esp-b'}});
  expect(play().disabled).toBe(false);
  view.rerender(panel(commands,false));
  expect(play().disabled).toBe(true);
  view.rerender(panel(commands));
  fireEvent.click(screen.getByText('other.bin'));
  expect(play().disabled).toBe(true);
  fireEvent.click(screen.getByText('mic.wav'));
  fireEvent.click(play());
  await waitFor(()=>expect(sent[1]).toEqual(['/api/devices/esp-b/commands',
    expect.objectContaining({action:'audio.play',bootId:'esp-b-boot',params:{mediaId:'recorded'}})]));
});
