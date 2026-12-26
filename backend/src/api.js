import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ROLES, authRoutes, authenticate, allow, userFromRequest } from './auth.js';
import { Alert } from './alerts.js';
import { log, bus } from './core.js';
import { Device, Telemetry } from './db.js';
import { Command, commandBody, sendCommand, PC_TASK } from './commands.js';

const params = z.object({ id: z.string().regex(/^[a-z0-9-]{3,32}$/) });
const query = z.object({ limit: z.coerce.number().int().min(1).max(500).default(60) });
const wrap = fn => (req, res, next) => fn(req, res).catch(next);

export function createApp(mqttClient) {
  const app = express().disable('x-powered-by').set('trust proxy', 2);
  app.get('/api/health', (_q, res) => {
    const s = { mongo: mongoose.connection.readyState === 1, mqtt: mqttClient.connected };
    res.status(s.mongo && s.mqtt ? 200 : 503).json(s);
  });
  app.use('/api', authRoutes(), authenticate, allow('device:read'));
  app.get('/api/devices', wrap(async (_q, res) => res.json(await Device.find().sort('_id').lean())));
  app.get('/api/devices/:id/telemetry', wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    const { limit } = query.parse(req.query);
    res.json((await Telemetry.find({ deviceId: id }).sort({ ts: -1 }).limit(limit).lean()).reverse());
  }));
  app.get('/api/devices/:id/commands', wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    res.json(await Command.find({ deviceId: id }).sort({ createdAt: -1 }).limit(10).lean());
  }));
  app.post('/api/devices/:id/commands', allow('device:command'), express.json({ limit: '1kb' }), wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    const user = req.user.username;
    const body = commandBody.parse(req.body);
    if ((body.target === 'wake' || PC_TASK.test(body.target)) && !ROLES[req.user.role].includes('pc:control'))
      return res.status(403).json({ error: 'forbidden' });
    res.status(202).json(await sendCommand(mqttClient, id, body, user));
  }));
  app.patch('/api/devices/:id', allow('device:manage'), wrap(async (req, res) => {
    const { id } = params.parse(req.params);
    const body = z.object({ name: z.string().trim().max(40), room: z.string().trim().max(40),
      tempMax: z.number().min(-40).max(125).nullable(), humMax: z.number().min(1).max(100).nullable() }).partial().strict().parse(req.body);
    const d = await Device.findByIdAndUpdate(id, body, { new: true }).lean();
    if (!d) return res.status(404).json({ error: 'device_not_found' });
    log.info({ by: req.user.username, id, ...body }, 'sửa thiết bị');
    bus.emit('device', d);
    res.json(d);
  }));
  app.get('/api/alerts', wrap(async (_q, res) => res.json(await Alert.find().sort({ open: -1, openedAt: -1 }).limit(20).lean())));
  app.post('/api/alerts/:id/ack', allow('device:command'), wrap(async (req, res) => {
    const id = z.string().regex(/^[a-f0-9]{24}$/).parse(req.params.id);
    const al = await Alert.findByIdAndUpdate(id, { ackedBy: req.user.username }, { new: true }).lean();
    if (!al) return res.status(404).json({ error: 'not_found' });
    bus.emit('alert', al);
    res.status(204).end();
  }));
  app.get('/api/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n');
    const send = d => res.write(`data: ${JSON.stringify(d)}\n\n`);
    // đóng stream khi token hết hạn hoặc bị thu hồi
    const ping = setInterval(async () => {
      try { if (await userFromRequest(req)) return res.write(': ping\n\n'); } catch {}
      res.end();
    }, 20000);
    bus.on('device', send);
    const sendCmd = c => res.write(`event: command\ndata: ${JSON.stringify(c)}\n\n`);
    bus.on('command', sendCmd);
    const sendAlert = x => res.write(`event: alert\ndata: ${JSON.stringify(x)}\n\n`);
    bus.on('alert', sendAlert);
    req.on('close', () => { clearInterval(ping); bus.off('device', send); bus.off('command', sendCmd); bus.off('alert', sendAlert); });
  });
  app.use((err, _req, res, _next) => {
    const bad = err instanceof z.ZodError;
    if (err.status && err.code) return res.status(err.status).json({ error: err.code });
    if (!bad) log.error({ err: err.message }, 'api');
    res.status(bad ? 400 : 500).json({ error: bad ? 'invalid_request' : 'internal_error' });
  });
  return app;
}
