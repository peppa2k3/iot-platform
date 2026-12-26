// Public, entirely synthetic demo. This image does not contain MQTT, DB or control code.
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';

if(process.argv.length!==3||process.argv[2]!=='--public-readonly-demo')throw Error('Explicit demo mode required');
const MAX_ROWS=500, MAX_STREAMS=20, MAX_CONNECTIONS=96;
const dist=new URL('../dist/',import.meta.url);
const files=new Map();
async function asset(path, type){
 const body=await readFile(new URL(path,dist));
 if(body.length>1024*1024)throw Error('Asset exceeds limit');
 files.set('/'+path,{body,type});
}
await asset('index.html','text/html; charset=utf-8');
files.set('/',files.get('/index.html'));
const assets=await readdir(new URL('assets/',dist),{withFileTypes:true});
if(assets.length>32)throw Error('Too many assets');
for(const item of assets){
 if(!item.isFile()||!/^[a-zA-Z0-9_.-]+\.(?:js|css)$/.test(item.name))throw Error('Unexpected build asset');
 await asset('assets/'+item.name,item.name.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8');
}
const started=Date.now();
const stamp=n=>new Date(n).toISOString();
function sample(id,i,n){return {_id:id+'-demo-'+i,deviceId:id,ts:stamp(n),
 temperature:Number((26+Math.sin(i/13)*1.7+Math.cos(i/5)*.4).toFixed(1)),
 humidity:Number((59+Math.cos(i/17)*5+Math.sin(i/7)*2).toFixed(1))};}
function dev(id,name,room,online,sensorState){return {_id:id,name,room,online,sensorState,protocolVersion:2,controlReady:false,
 sensorReady:online&&sensorState==='ok',lastSeen:stamp(started-(online?0:120000)),lastTelemetryAt:null,telemetry:{}};}
const devices=[dev('lab-a','Phòng máy','Tầng 1',true,'ok'),dev('store-b','Kho thiết bị','Tầng 2',true,'error'),dev('outside-c','Cảm biến cửa','Ngoài trời',false,'unknown')];
const history=new Map(devices.map((d,i)=>[d._id,Array.from({length:160},(_,n)=>sample(d._id,n,started-(160-n)*15000-i*60000))]));
let sequence=160;
for(const d of devices){const row=history.get(d._id).at(-1);d.lastTelemetryAt=row.ts;if(d.sensorReady)d.telemetry={temperature:row.temperature,humidity:row.humidity};}
const headers={'X-Robots-Tag':'noindex, nofollow, noarchive','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
 'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"};
function send(req,res,status,type,body){
 res.writeHead(status,{...headers,'Content-Type':type,'Content-Length':Buffer.byteLength(body)});
 res.end(req.method==='HEAD'?undefined:body);
}
const json=(req,res,status,data)=>send(req,res,status,'application/json; charset=utf-8',JSON.stringify(data));
const streams=new Set();
function emit(type,data){const frame=(type?'event: '+type+'\n':'')+'data: '+JSON.stringify(data)+'\n\n';
 for(const res of streams){if(res.destroyed||res.writableLength>65536){res.destroy();streams.delete(res);}else res.write(frame);}}
const server=createServer({maxHeaderSize:8192,headersTimeout:10000,requestTimeout:10000,keepAliveTimeout:3000},(req,res)=>{
 if(req.method!=='GET'&&req.method!=='HEAD'){res.setHeader('Allow','GET, HEAD');res.setHeader('Connection','close');return json(req,res,405,{error:'demo_read_only'});}
 if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)!==0){res.setHeader('Connection','close');return json(req,res,400,{error:'invalid_request'});}
 const raw=req.url||'';
 if(!raw.startsWith('/')||raw.startsWith('//')||raw.length>512||raw.includes('\\'))return json(req,res,400,{error:'invalid_request'});
 let url;try{url=new URL(raw,'http://demo.invalid');}catch{return json(req,res,400,{error:'invalid_request'});}
 const p=url.pathname;
 // The host broker probes the exact root route with one unpredictable 16-hex marker.
 const brokerProbe=p==='/'&&/^\?infra_check=[a-f0-9]{16}$/.test(url.search);
 if(files.has(p)&&(!url.search||brokerProbe)){const f=files.get(p);return send(req,res,200,f.type,f.body);}
 if(p==='/health')return json(req,res,200,{status:'ok',mode:'public-readonly-demo'});
 if(p==='/robots.txt')return send(req,res,200,'text/plain; charset=utf-8','User-agent: *\nDisallow: /\n');
 if(p==='/api/auth/me')return json(req,res,200,{username:'Khách demo',role:'viewer',permissions:['device:read'],demo:true});
 if(p==='/api/devices')return json(req,res,200,devices);
 if(p==='/api/alerts')return json(req,res,200,[{_id:'demo-alert',deviceId:'outside-c',type:'offline',open:true,openedAt:stamp(started)}]);
 if(p==='/api/stream'){
  if(req.method==='HEAD')return json(req,res,405,{error:'get_required'});
  if(streams.size>=MAX_STREAMS){res.setHeader('Retry-After','15');return json(req,res,503,{error:'demo_stream_limit'});}
  res.writeHead(200,{...headers,'Content-Type':'text/event-stream','Connection':'keep-alive','X-Accel-Buffering':'no'});
  res.write('retry: 15000\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;
 }
 const match=/^\/api\/devices\/([a-z-]+)\/(telemetry|commands)$/.exec(p);
 if(match&&history.has(match[1])){
  if(match[2]==='commands')return json(req,res,200,[]);
  const q=url.searchParams;
  if([...q.keys()].some(k=>!['limit','minutes'].includes(k)||q.getAll(k).length!==1))return json(req,res,400,{error:'invalid_request'});
  const valid=(name,max)=>!q.has(name)||(/^\d{1,5}$/.test(q.get(name))&&Number(q.get(name))>=1&&Number(q.get(name))<=max);
  if(!valid('limit',MAX_ROWS)||!valid('minutes',43200))return json(req,res,400,{error:'invalid_request'});
  const cutoff=q.has('minutes')?Date.now()-Number(q.get('minutes'))*60000:-Infinity;
  return json(req,res,200,history.get(match[1]).filter(r=>Date.parse(r.ts)>=cutoff).slice(-Number(q.get('limit')??60)));
 }
 return json(req,res,404,{error:'not_found'});
});
server.maxConnections=MAX_CONNECTIONS;
server.maxRequestsPerSocket=100;
const timer=setInterval(()=>{
 const ts=Date.now();
 for(const d of devices){
  if(!d.online)continue;d.lastSeen=stamp(ts);
  if(d.sensorReady){const row=sample(d._id,sequence++,ts),rows=history.get(d._id);rows.push(row);if(rows.length>MAX_ROWS)rows.shift();d.lastTelemetryAt=row.ts;d.telemetry={temperature:row.temperature,humidity:row.humidity};emit('telemetry',row);}
  emit('',d);
 }
},5000);
function stop(){clearInterval(timer);for(const r of streams)r.end();server.close(()=>process.exit(0));server.closeIdleConnections();setTimeout(()=>{server.closeAllConnections();process.exit(0);},3000).unref();}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
// The container entrypoint explicitly selects the all-interface listener; local verification stays loopback.
const host=process.env.DEMO_BIND==='container'?'0.0.0.0':'127.0.0.1';
server.listen(8080,host);
