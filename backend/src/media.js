// Single-process, bounded mailbox. No paths, public URLs, disk or MQTT payloads.
import express from 'express';
import {randomUUID} from 'node:crypto';
import {permitted} from './profiles.js';

export const MAX_BYTES=320044, MEDIA_TTL=60000;
const lifetime=15*60000, items=new Map(), tickets=new Map(), receipts=new Map();
const upload=new Set(['audio.capture','file.send']);
export const isMedia=a=>upload.has(a)||a==='audio.play'||a==='file.receive';
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code});};
const wrap=fn=>(req,res,next)=>fn(req,res).catch(next);
function sweep(){
  const now=Date.now();
  for(const map of [items,tickets,receipts]){
    for(const [id,v] of map)if(v.expiresAt<=now)map.delete(id);
  }
}
setInterval(sweep,15000).unref();

export function validWav(b){
  return b.length>=46&&b.length<=MAX_BYTES&&!(b.length%2)&&
    b.toString('latin1',0,4)==='RIFF'&&b.readUInt32LE(4)===b.length-8&&
    b.toString('latin1',8,16)==='WAVEfmt '&&b.readUInt32LE(16)===16&&
    b.readUInt16LE(20)===1&&b.readUInt16LE(22)===1&&b.readUInt32LE(24)===16000&&
    b.readUInt32LE(28)===32000&&b.readUInt16LE(32)===2&&b.readUInt16LE(34)===16&&
    b.toString('latin1',36,40)==='data'&&b.readUInt32LE(40)===b.length-44;
}
function save(user,kind,data,name,source='web',commandId){
  if(kind==='wav'&&!validWav(data))fail(422,'invalid_wav');
  sweep();
  const total=[...items.values()].reduce((n,v)=>n+v.bytes,0);
  if(items.size>=32||total+data.length>8*1024*1024)fail(507,'media_full');
  const id=randomUUID(),createdAt=Date.now(),expiresAt=createdAt+lifetime;
  const safe=typeof name==='string'?name.replace(/[^\p{L}\p{N}_. -]/gu,'_').slice(0,80):'';
  const meta={id,kind,name:safe||source+'-'+id.slice(0,8)+(kind==='wav'?'.wav':'.bin'),
    bytes:data.length,createdAt,expiresAt,source,commandId};
  items.set(id,{...meta,user,data});
  return meta;
}
export function lookup(user,id,action){
  sweep();
  const m=items.get(id);
  if(!m||m.user!==user)fail(404,'media_missing');
  if(action==='audio.play'&&m.kind!=='wav')fail(422,'invalid_wav');
  return m;
}
export function issueTicket(c){
  sweep();
  const ticket=randomUUID();
  tickets.set(ticket,{...c,expiresAt:+new Date(c.expiresAt)});
  return {ticket};
}
export function endTransfer(id){
  receipts.delete(id);
  for(const [k,v] of tickets)if(v._id===id)tickets.delete(k);
}
export function transferred(c,result){
  const r=receipts.get(c._id);
  return !!r&&r.expiresAt>Date.now()&&(c.action==='audio.play'||r.bytes===result.bytes);
}

// Reserve capacity before buffering even one byte. Compressed and chunked
// requests are unnecessary for these small objects and are rejected.
let active=0;
function capacity(req,res,next){
  if(active>=4)return res.status(429).json({error:'media_busy'});
  active++;
  const timer=setTimeout(()=>res.destroy(),25000);
  res.once('close',()=>{clearTimeout(timer);active--;});
  next();
}
const raw=express.raw({type:'application/octet-stream',limit:MAX_BYTES,inflate:false});
async function body(req,res){
  const n=Number(req.get('Content-Length'));
  if(!Number.isSafeInteger(n)||n<1||n>MAX_BYTES)fail(413,'invalid_size');
  if(!req.is('application/octet-stream')||req.get('Content-Encoding'))fail(415,'binary_required');
  await new Promise((resolve,reject)=>raw(req,res,e=>e?reject(e):resolve()));
  if(!Buffer.isBuffer(req.body)||req.body.length!==n)fail(400,'incomplete');
  return req.body;
}
function send(res,m){
  res.set({'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff',
    'Content-Disposition':'attachment; filename="'+m.id+(m.kind==='wav'?'.wav':'.bin')+'"'});
  // No ETag, conditional 304, or range transformations on a single-use GET.
  res.set('Content-Length',String(m.bytes)).end(m.data);
}
export function mediaRoutes(){
  const r=express.Router();
  r.get('/',(req,res)=>{
    sweep();
    res.json([...items.values()].filter(m=>m.user===req.user.username)
      .map(({user,data,...meta})=>meta).reverse());
  });
  r.post('/',capacity,wrap(async(req,res)=>{
    const {kind,name}=req.query;
    if(!['wav','file'].includes(kind))fail(400,'invalid_kind');
    res.status(201).json(save(req.user.username,kind,await body(req,res),name));
  }));
  r.get('/:id',capacity,wrap(async(req,res)=>send(res,lookup(req.user.username,req.params.id))));
  r.delete('/:id',wrap(async(req,res)=>{
    items.delete(lookup(req.user.username,req.params.id).id);
    res.status(204).end();
  }));
  return r;
}

// Only this endpoint uses device credentials instead of the browser cookie.
// A ticket is consumed synchronously, and cannot be exchanged in another direction.
export function deviceTransfer(client,Command,Device,allowed){
  async function check(c){
    const [pending,d]=await Promise.all([
      Command.exists({_id:c._id,deviceId:c.deviceId,bootId:c.bootId,brokerEpoch:c.brokerEpoch,
        action:c.action,policyRevision:c.policyRevision,status:'pending',expiresAt:{$gt:new Date()}}),
      Device.findById(c.deviceId).lean()
    ]);
    if(!pending||!d?.online||!client.connected||client.presenceEpoch!==c.brokerEpoch||
      d.presenceEpoch!==c.brokerEpoch||d.bootId!==c.bootId||c.policyRevision!==d.policyRevision||
      !allowed(c.deviceId)||!permitted(d,c.action)||c.expiresAt<=Date.now())fail(403,'transfer_expired');
  }
  return [capacity,wrap(async(req,res)=>{
    res.set('Cache-Control','no-store');
    const key=/^Bearer ([a-f0-9-]{36})$/.exec(req.get('Authorization')??'')?.[1];
    const c=tickets.get(key);
    if(!c||req.method!==(upload.has(c.action)?'PUT':'GET'))fail(403,'invalid_transfer');
    tickets.delete(key);
    await check(c);
    if(upload.has(c.action)){
      const data=await body(req,res);
      const capture=c.action==='audio.capture';
      if(capture&&data.length!==160044)fail(422,'invalid_duration');
      await check(c);
      if(res.destroyed)return;
      save(c.user,capture?'wav':'file',data,null,c.deviceId,c._id);
      receipts.set(c._id,{bytes:data.length,expiresAt:c.expiresAt});
      res.status(201).end();
    }else{
      const m=lookup(c.user,c.params.mediaId,c.action);
      res.once('finish',()=>receipts.set(c._id,{bytes:m.bytes,expiresAt:c.expiresAt}));
      send(res,m);
    }
  })];
}
