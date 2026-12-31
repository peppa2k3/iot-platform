// Local-only fixture and optional read-only demo. Never connects to Mongo,
// MQTT, external services or real devices.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const demo = process.argv.includes('--demo');
const portArg = process.argv.indexOf('--port');
const port = portArg === -1 ? demo ? 4177 : 4176 : Number(process.argv[portArg+1]);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port không hợp lệ');
const MAX_SAMPLES=500;
const now=Date.now();
const sample=(id,i=0)=>({_id:`${id}-${i}`,deviceId:id,ts:new Date(now-90_000+i*5_000).toISOString(),temperature:25+i/10,humidity:55+i/2});
const demoSample=(id,i,ts)=>({
  _id:`${id}-demo-${i}`,deviceId:id,ts:new Date(ts).toISOString(),
  temperature:Number((26+Math.sin(i/13)*1.7+Math.cos(i/5)*.4).toFixed(1)),
  humidity:Number((59+Math.cos(i/17)*5+Math.sin(i/7)*2).toFixed(1))
});
const device=(id,name,room,online=true,sensorState='ok')=>({_id:id, name,room,online,sensorState, sensorReady:online&&sensorState==='ok',protocolVersion:2,controlReady:!demo&&online,lastSeen:new Date(now).toISOString(),lastTelemetryAt:new Date(now-5000).toISOString(),telemetry:{led:false,...(sensorState==='ok'?{temperature:26.4,humidity:61}: {})}});
const devices=[device('lab-a','Phòng máy','Tầng 1'),device('store-b','Kho thiết bị','Tầng 2',true,'error'),device('outside-c','Cảm biến cửa','Ngoài trời',false,'unknown')];
let sequence=160;
const samples=new Map(devices.map((d,index)=>[d._id,demo
  ? Array.from({length:160},(_,i)=>demoSample(d._id,i,now-(160-i)*15_000-index*60_000))
  : Array.from({length:10},(_,i)=>sample(d._id,i))]));
if(demo)for(const d of devices){
  const latest=samples.get(d._id).at(-1);
  d.lastTelemetryAt=latest.ts;
  if(!d.online)d.lastSeen=new Date(now-120_000).toISOString();
  if(d.sensorReady)d.telemetry={temperature:latest.temperature,humidity:latest.humidity};
  else d.telemetry={};
}
const counts={};
const streams=new Set();
const json=(res,data,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
const emit=(type,data)=>{
  for(const stream of streams){
    if(stream.destroyed||stream.writableLength>65536){stream.destroy();streams.delete(stream);continue;}
    stream.write(`${type?'event: '+type+'\n':''}data: ${JSON.stringify(data)}\n\n`);
  }
};
const root=resolve('dist');
const server=createServer(async(req,res)=>{
 let url;
 try{url=new URL(req.url,'http://127.0.0.1');}catch{return json(res,{error:'invalid_request'},400);}
 const path=url.pathname;
 // In demo mode all mutation requests and fixture-control endpoints are denied,
 // including auth, device settings, commands and alerts. No synthetic action path.
 if(demo&&(req.method!=='GET'||path.startsWith('/_fixture/')))return json(res,{error:'demo_read_only'},405);
 if(!demo)counts[path]=(counts[path]||0)+1;
 if(path==='/api/health')return json(res,{mqtt:true,mongo:true});
 if(path==='/api/auth/me') return json(res,demo
   ? {username:'Khách demo',role:'viewer',permissions:['device:read'],demo:true}
   : {username:'demo',role:'operator',permissions:['device:read','device:command']});
 if(path==='/api/devices') return json(res,devices);
 if(path==='/api/alerts') return json(res,[{_id:'fixture-alert',deviceId:'outside-c',type:'offline',open:true,openedAt:new Date(now).toISOString()}]);
 if(path==='/api/stream'){
   if(demo&&streams.size>=20)return json(res,{error:'demo_stream_limit'},503);
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive'});res.write('retry: 1300\n\n');streams.add(res);
   res.on('close',()=>streams.delete(res));return;
 }
 const telemetry=/^\/api\/devices\/([a-z-]+)\/telemetry$/.exec(path);
 if(telemetry){
   const list=samples.get(telemetry[1])||[];
   if(!demo)return json(res,list);
   const limit=Number(url.searchParams.get('limit')??60);
   const minutes=url.searchParams.has('minutes')?Number(url.searchParams.get('minutes')):null;
   if(!Number.isInteger(limit)||limit<1||limit>MAX_SAMPLES||
      (minutes!==null&&(!Number.isInteger(minutes)||minutes<1||minutes>43200)))return json(res,{error:'invalid_request'},400);
   const from=minutes===null?-Infinity:Date.now()-minutes*60000;
   return json(res,list.filter(r=>Date.parse(r.ts)>=from).slice(-limit));
 }
 const commands=/^\/api\/devices\/([a-z-]+)\/commands$/.exec(path);
 if(commands&&req.method==='GET') return json(res,[]);
 if(!demo&&path==='/_fixture/reset-samples'&&req.method==='POST'){
   const id=devices[0]._id;
   samples.set(id,Array.from({length:10},(_,i)=>sample(id,i)));
   return json(res,{ok:true});
 }
 if(path==='/_fixture/pulse'&&req.method==='POST'){
   const d=devices[0]; const row=sample(d._id,10);
   const list=samples.get(d._id); if(!list.some(x=>x._id===row._id))list.push(row);
   for(let i=0;i<5;i++)emit('',{...d,lastSeen:new Date().toISOString()});
   emit('telemetry',row);emit('telemetry',row);
   return json(res,{ok:true});
 }
 if(path==='/_fixture/disconnect'&&req.method==='POST'){
   for(const s of streams)s.end();return json(res,{ok:true});
 }
 if(path==='/_fixture/counts') return json(res,counts);
 // All mutations not expressly simulated in the testing fixture are refused.
 if(path.startsWith('/api/')||path.startsWith('/_fixture/')) return json(res,{error:demo?'demo_read_only':'fixture_only'},405);
 const file=resolve(root,'.'+(path==='/'?'/index.html':path));
 if(!file.startsWith(root+sep))return res.writeHead(404).end();
 try{
   const data=await readFile(file);res.writeHead(200,{'content-type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css'}[extname(file)]||'application/octet-stream')});res.end(data);
 }catch{res.writeHead(404).end();}
});
if(demo){
  const timer=setInterval(()=>{
    const ts=Date.now();
    for(const d of devices){
      if(!d.online)continue;
      d.lastSeen=new Date(ts).toISOString();
      if(d.sensorState==='ok'){
        const row=demoSample(d._id,sequence++,ts);
        const list=samples.get(d._id);
        list.push(row);
        if(list.length>MAX_SAMPLES)list.splice(0,list.length-MAX_SAMPLES);
        d.lastTelemetryAt=row.ts;d.telemetry={temperature:row.temperature,humidity:row.humidity};
        emit('telemetry',row);
      }
      emit('',d);
    }
  },5000);
  server.on('close',()=>clearInterval(timer));
}
server.listen(port,'127.0.0.1',()=>{
 const address=server.address();
 if(demo)console.log(`DEMO_URL=http://127.0.0.1:${address.port}\nDemo IoT: dữ liệu giả lập, chỉ đọc, không kết nối thiết bị thật. Mở URL trên trình duyệt; Ctrl+C để dừng.`);
 else console.log('test fixture ready');
});
