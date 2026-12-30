import {mediaRoutes,deviceTransfer} from './media.js';
import express from 'express';
import mongoose from 'mongoose';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { isOwner,permissions,ROLES, authRoutes, authenticate, allow, userFromRequest, ownerOnly } from './auth.js';
import { Audit, recordAudit } from './audit.js';
import { config, realDeviceIds } from './config.js';
import { idSchema, publicDevice } from './protocol.js';
import { isPrivateAction,catalog } from './profiles.js';
import { Alert } from './alerts.js';
import { ownerRoutes } from './owner.js';
import { deviceLabelSchema } from './device-management.js';
import { credentialRegistryEnabled, registryReady, registryDevices, isEnrolledDevice } from './provisioner.js';
import { log, bus } from './core.js';
import { Device, Telemetry } from './db.js';
import { Command, commandBody, sendCommand, PC_TASK, publicCommand } from './commands.js';

const params = z.object({ id: idSchema });
const query = z.object({ limit: z.coerce.number().int().min(1).max(500).default(60), minutes: z.coerce.number().int().min(1).max(43200).optional() }).strict();
const wrap = fn => (req, res, next) => fn(req, res).catch(next);

export function createApp(mqttClient, {serveUi=false}={}) {
  const app = express().disable('x-powered-by').set('trust proxy', serveUi?1:2);
  if(serveUi){
    app.use((_req,res,next)=>{
      res.set({'X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff',
        'Cache-Control':'no-store','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
      next();
    });
    app.get('/robots.txt',(_req,res)=>res.type('text/plain').send('User-agent: *\nDisallow: /\n'));
  }
  let streamCount=0;
  app.all('/api/media/transfer',deviceTransfer(mqttClient,Command,Device,id=>allowed(id)));
  app.use('/api',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(config.REAL_DEPLOYMENT&&!['GET','HEAD'].includes(req.method)&&req.get('Origin')!==config.SITE_ORIGIN)return res.status(403).json({error:'invalid_origin'});
    next();
  });
  const activeIds=()=>credentialRegistryEnabled?registryDevices().filter(d=>d.enabled).map(d=>d.id):config.REAL_DEPLOYMENT&&realDeviceIds.size?[...realDeviceIds]:null;
  const allowed=id=>credentialRegistryEnabled?isEnrolledDevice(id):!(config.REAL_DEPLOYMENT&&realDeviceIds.size&&!realDeviceIds.has(id));
  const queryActive=field=>{const ids=activeIds();return ids?{[field]:{$in:ids}}:{}};
  const commandView=(c,user)=>{
    const out=publicCommand(c);
    if(!isOwner(user)&&isPrivateAction(out.action)){delete out.result;delete out.params;}
    return out;
  };
  const view = (d,user) => {
    const out=publicDevice(d,mqttClient.presenceEpoch,Date.now(),config.OFFLINE_AFTER_SEC*1000);
    if(!isOwner(user) && out.deviceType==='audio' && out.telemetry){
      const {peak,gaps,fileBytes,...health}=out.telemetry;
      out.telemetry=health;
    }
    const can=permissions(user).includes('device:command');
    out.actions=out.actions.filter(a=>can&&(!isPrivateAction(a)||isOwner(user)));
    out.availableActions=out.availableActions.filter(a=>out.actions.includes(a));
    if(!can || (out.protocolVersion===3&&!out.availableActions.length))out.controlReady=false;
    return out;
  };
  app.get(serveUi?['/api/health','/health']:['/api/health'], (_q, res) => {
    const s = { mongo: mongoose.connection.readyState === 1, mqtt: !!(mqttClient.connected && mqttClient.presenceEpoch) };
    if(credentialRegistryEnabled)s.credentials=registryReady();
    res.status(Object.values(s).every(Boolean)?200:503).json(s);
  });
  app.use('/api/media',authenticate,ownerOnly,mediaRoutes());
  app.use('/api', authRoutes(), authenticate, allow('device:read'));
  app.use('/api/owner',ownerOnly,ownerRoutes(mqttClient));
  app.get('/api/profiles',(_req,res)=>res.json({protocolVersion:3,profiles:catalog}));
  app.get('/api/devices',wrap(async(req,res)=>res.json((await Device.find(queryActive('_id')).sort('_id').limit(256).lean()).map(d=>view(d,req.user)))));
  app.use('/api/devices/:id',(req,res,next)=>{if(!allowed(req.params.id))return res.status(404).json({error:'device_not_found'});next();});
  app.get('/api/devices/:id',wrap(async(req,res)=>{
    const {id}=params.parse(req.params);
    const device=await Device.findById(id).lean();
    if(!device || !allowed(id))return res.status(404).json({error:'device_not_found'});
    res.json(view(device,req.user));
  }));
  app.get('/api/devices/:id/telemetry', wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    const { limit, minutes } = query.parse(req.query);
    const filter = {deviceId: id, ...(minutes ? {ts: {$gte: new Date(Date.now()-minutes*60000)}} : {})};
    res.json((await Telemetry.find(filter).sort({ ts: -1, _id: -1 }).limit(limit).lean()).reverse());
  }));
  app.get('/api/devices/:id/commands', wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    res.json((await Command.find({ deviceId: id }).sort({ createdAt: -1 }).limit(10).lean()).map(c=>commandView(c,req.user)));
  }));
  app.post('/api/devices/:id/commands', allow('device:command'), express.json({ limit: '1kb' }), wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    const user = req.user.username;
    const body = commandBody.parse(req.body);
    if(body.action && isPrivateAction(body.action) && !isOwner(req.user))return res.status(403).json({error:'forbidden'});
    if ((body.target === 'wake' || PC_TASK.test(body.target)) && (config.REAL_DEPLOYMENT || !ROLES[req.user.role].includes('pc:control')))
      return res.status(403).json({ error: 'forbidden' });
    res.status(202).json(await sendCommand(mqttClient, id, body, user));
  }));
  app.patch('/api/devices/:id', allow('device:manage'), wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    const body = z.object({ name: deviceLabelSchema, room: deviceLabelSchema,
      tempMax: z.number().min(-40).max(125).nullable(), humMax: z.number().min(1).max(100).nullable() }).partial().strict().refine(x => Object.keys(x).length > 0).parse(req.body);
    if('room' in body)body.location=body.room;
    const d = await Device.findByIdAndUpdate(id, body, { returnDocument: 'after',runValidators:true }).lean();
    if (!d) return res.status(404).json({ error: 'device_not_found' });
    await recordAudit('device.update',req.user.username,id);
    bus.emit('device', d);
    res.json(view(d,req.user));
  }));
  app.get('/api/audit', allow('user:manage'), wrap(async (req, res) => {
    const {limit} = z.object({limit:z.coerce.number().int().min(1).max(100).default(50)}).strict().parse(req.query);
    res.json(await Audit.find().sort({at:-1,_id:-1}).limit(limit).lean());
  }));
  app.get('/api/alerts', wrap(async (_q, res) => res.json(await Alert.find(queryActive('deviceId')).sort({ open: -1, openedAt: -1 }).limit(20).lean())));
  app.post('/api/alerts/:id/ack', allow('device:command'), wrap(async (req, res) => {
    const id = z.string().regex(/^[a-f0-9]{24}$/).parse(req.params.id);
    const al = await Alert.findOneAndUpdate({_id:id,...queryActive('deviceId')}, { ackedBy: req.user.username }, { returnDocument: 'after' }).lean();
    if (!al) return res.status(404).json({ error: 'not_found' });
    await recordAudit('alert.ack',req.user.username,id);
    bus.emit('alert', al);
    res.status(204).end();
  }));
  app.get('/api/stream', (req, res) => {
    if(streamCount>=20){res.setHeader('Retry-After','15');return res.status(503).json({error:'stream_limit'});}
    streamCount++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const write = data => {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength > 65536) return res.destroy(); // slow readers reconnect and reload their snapshot
      res.write(data);
    };
    const send = d => allowed(d._id)&&write(`data: ${JSON.stringify(view(d,req.user))}\n\n`);
    // đóng stream khi token hết hạn hoặc bị thu hồi
    const ping = setInterval(async () => {
      try { if (await userFromRequest(req)) return write(': ping\n\n'); } catch {}
      res.end();
    }, 20000);
    bus.on('device', send);
    const sendCmd = c => allowed(c.deviceId)&&write(`event: command\ndata: ${JSON.stringify(commandView(c,req.user))}\n\n`);
    bus.on('command', sendCmd);
    const sendAlert = x => allowed(x.deviceId)&&write(`event: alert\ndata: ${JSON.stringify(x)}\n\n`);
    bus.on('alert', sendAlert);
    const sendTelemetry = x => allowed(x.deviceId)&&write(`event: telemetry\ndata: ${JSON.stringify(x)}\n\n`);
    const revoke = name => {if(name===req.user.username)res.end();};
    bus.on('telemetry',sendTelemetry); bus.on('revoke',revoke);
    const registry=()=>write('event: registry\ndata: {}\n\n');
    bus.on('registry',registry);
    res.on('close', () => { bus.off('registry',registry);streamCount--;clearInterval(ping); bus.off('telemetry',sendTelemetry); bus.off('revoke',revoke); bus.off('device', send); bus.off('command', sendCmd); bus.off('alert', sendAlert); });
  });
  app.use('/api',(_req,res)=>res.status(404).json({error:'not_found'}));
  if(serveUi){
    const dist=fileURLToPath(new URL('../web-dist/',import.meta.url));
    app.use(express.static(dist,{index:'index.html',dotfiles:'deny',fallthrough:true,redirect:false,cacheControl:false,maxAge:0}));
    app.get('/',(_req,res)=>res.sendFile('index.html',{root:dist,dotfiles:'deny'}));
    // Current dashboard is a single root route. Don't return the SPA for API misses
    // or arbitrary paths that might otherwise be mistaken for authenticated data.
    app.use((_req,res)=>res.status(404).json({error:'not_found'}));
  }
  app.use((err, _req, res, _next) => {
    const bad = err instanceof z.ZodError;
    if (err.type === 'entity.too.large') return res.status(413).json({error:'request_too_large'});
    if (err.type === 'entity.parse.failed') return res.status(400).json({error:'invalid_json'});
    if (err.status && err.code) return res.status(err.status).json({ error: err.code });
    if (!bad) log.error({ errorType: err.name }, 'api');
    res.status(bad ? 400 : 500).json({ error: bad ? 'invalid_request' : 'internal_error' });
  });
  return app;
}
