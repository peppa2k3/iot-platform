import express from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from './config.js';
import { recordAudit } from './audit.js';
import { log, bus } from './core.js';

export const ROLES = {
  viewer: ['device:read'],
  operator: ['device:read', 'device:command'],
  admin: ['device:read', 'device:command', 'device:manage', ...(config.PC_CONTROL_ENABLED&&!config.REAL_DEPLOYMENT?['pc:control']:[]), 'user:manage'],
};
const User = mongoose.model('User', new mongoose.Schema({
  username: { type: String, unique: true }, passwordHash: String, role: String,
  active: { type: Boolean, default: true }, tokenVersion: { type: Number, default: 0 },
}, { versionKey: false, timestamps: true }));

const username = z.string().regex(/^[a-z0-9._-]{3,32}$/);
const bcryptInput = z.string().max(72).refine(s=>Buffer.byteLength(s,'utf8')<=72, 'Password too long');
const password = z.string().min(config.REAL_DEPLOYMENT?16:10).pipe(bcryptInput);
const role = z.enum(['viewer', 'operator', 'admin']);
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });
const profile = u => ({ username: u.username, role: u.role, permissions: ROLES[u.role] });
const cookie = { httpOnly: true, sameSite: 'strict', secure: config.COOKIE_SECURE, path: '/api' };
const hash = p => bcrypt.hash(p, 12);
const dummy = await hash('khong-ton-tai');

export async function bootstrapAdmin() {
  await User.init();
  if (await User.exists({})) return;
  const name = username.parse(config.ADMIN_USER);
  await User.create({ username: name, passwordHash: await hash(password.parse(config.ADMIN_PASSWORD)), role: 'admin' });
  log.info({ username: name }, 'đã tạo admin đầu tiên');
}

export async function userFromRequest(req) {
  const token = req.headers.cookie?.match(/(?:^|;\s*)token=([^;]+)/)?.[1];
  if (!token) return null;
  let claims;
  try { claims = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }); } catch { return null; }
  const u = await User.findById(claims.sub).lean();
  return u && u.active && u.tokenVersion === claims.v ? u : null;
}
export const authenticate = wrap(async (req, res, next) => {
  req.user = await userFromRequest(req);
  return req.user ? next() : fail(res, 401, 'unauthenticated');
});
export const allow = perm => (req, res, next) => ROLES[req.user.role]?.includes(perm) ? next() : fail(res, 403, 'forbidden');

let loginActive=0,loginWindow=Date.now(),loginBudget=0;
const attempts = new Map();
setInterval(() => attempts.clear(), 15 * 60000).unref();

export function authRoutes() {
  const r = express.Router();
  r.use(express.json({ limit: '1kb' }));
  // chống CSRF: mọi thao tác ghi phải là JSON
  r.use((req, res, next) => req.method === 'GET' || req.is('application/json') ? next() : fail(res, 415, 'json_required'));

  r.post('/auth/login', wrap(async (req, res) => {
    if (!attempts.has(req.ip) && attempts.size>=10000) return fail(res,429,'too_many_attempts');
    const n = (attempts.get(req.ip) ?? 0) + 1;
    attempts.set(req.ip, n);
    if (n > 10) return fail(res, 429, 'too_many_attempts');
    if(Date.now()-loginWindow>=60000){loginWindow=Date.now();loginBudget=0;}
    if(loginActive>=2||loginBudget>=30)return fail(res,429,'too_many_attempts');
    loginActive++;loginBudget++;
    try {
    const body = z.object({ username, password: bcryptInput }).strict().parse(req.body);
    const u = await User.findOne({ username: body.username }).lean();
    const ok = await bcrypt.compare(body.password, u?.passwordHash ?? dummy);
    if (!ok || !u?.active) { log.warn({ username: body.username, ip: req.ip }, 'đăng nhập sai'); return fail(res, 401, 'invalid_credentials'); }
    attempts.delete(req.ip);
    const token = jwt.sign({ v: u.tokenVersion }, config.JWT_SECRET, { subject: String(u._id), expiresIn: '8h' });
    res.cookie('token', token, { ...cookie, maxAge: 8 * 3600000 }).json(profile(u));
    } finally {loginActive--;}
  }));
  r.post('/auth/logout', (_req, res) => res.clearCookie('token', cookie).status(204).end());
  r.get('/auth/me', authenticate, (req, res) => res.json(profile(req.user)));

  r.use('/users', authenticate, allow('user:manage'));
  r.get('/users', wrap(async (_req, res) => res.json(await User.find({}, 'username role active').sort('username').lean())));
  r.post('/users', wrap(async (req, res) => {
    const b = z.object({ username, password, role }).strict().parse(req.body);
    try { await User.create({ username: b.username, role: b.role, passwordHash: await hash(b.password) }); }
    catch (e) { if (e.code === 11000) return fail(res, 409, 'username_taken'); throw e; }
    await recordAudit('user.create',req.user.username,b.username);
    res.status(201).end();
  }));
  r.patch('/users/:username', wrap(async (req, res) => {
    const name = username.parse(req.params.username);
    const { password: p, ...set } = z.object({ role, active: z.boolean(), password }).partial().strict().refine(x=>Object.keys(x).length>0).parse(req.body);
    if (name === req.user.username) return fail(res, 409, 'cannot_edit_self');
    if (p) set.passwordHash = await hash(p);
    const u = await User.findOneAndUpdate({ username: name }, { $set: set, $inc: { tokenVersion: 1 } });
    if (!u) return fail(res, 404, 'user_not_found');
    bus.emit('revoke',name);
    await recordAudit('user.update',req.user.username,name);
    res.status(204).end();
  }));
  return r;
}
