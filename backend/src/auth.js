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
const password = z.string().min(config.REAL_DEPLOYMENT?16:10).pipe(bcryptInput)
  .refine(s=>!config.REAL_DEPLOYMENT||new Set(s).size>=8,'Choose a strong password');
const managedRole = z.enum(['viewer', 'operator']);
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });
export const isOwner = u => !!u&&u.active!==false&&u.role==='admin'&&u.username===config.ADMIN_USER;
export function permissions(u) {
  return (ROLES[u?.role]??[]).filter(p=>p!=='user:manage'||isOwner(u));
}
const profile = u => ({username:u.username,role:u.role,permissions:permissions(u)});
const userView = u => ({id:u.username,username:u.username,role:u.role,active:u.active===true,
  createdAt:u.createdAt,updatedAt:u.updatedAt});
const cookie = { httpOnly: true, sameSite: 'strict', secure: config.COOKIE_SECURE, path: '/api' };
const hash = p => bcrypt.hash(p, 12);
const dummy = await hash('khong-ton-tai');

export async function bootstrapAdmin() {
  await User.init();
  if (await User.exists({})) {
    // Never replace an existing owner password from a bootstrap environment
    // variable after the owner has changed it in the management UI.
    const actual=await User.findOne({username:config.ADMIN_USER}).lean();
    if(config.REAL_DEPLOYMENT&&!isOwner(actual))throw new Error('Configured owner missing or inactive; administrator recovery required');
    return;
  }
  const name = username.parse(config.ADMIN_USER);
  await User.create({ username: name, passwordHash: await hash(password.parse(config.ADMIN_PASSWORD)), role: 'admin' });
  log.info({ username: name }, 'đã tạo admin đầu tiên');
}

export async function userFromRequest(req) {
  const token = req.headers.cookie?.match(/(?:^|;\s*)token=([^;]+)/)?.[1];
  if (!token) return null;
  let claims;
  try { claims = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }); } catch { return null; }
  if(!/^[a-f0-9]{24}$/.test(claims?.sub??'')||!Number.isSafeInteger(claims?.v))return null;
  const u = await User.findById(claims.sub).lean();
  return u&&u.active===true&&ROLES[u.role]&&u.tokenVersion===claims.v ? u:null;
}
export const authenticate = wrap(async (req, res, next) => {
  req.user = await userFromRequest(req);
  return req.user ? next() : fail(res, 401, 'unauthenticated');
});
export const allow = perm => (req,res,next)=>permissions(req.user).includes(perm)?next():fail(res,403,'forbidden');
export const ownerOnly=(req,res,next)=>isOwner(req.user)?next():fail(res,403,'forbidden');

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
    if (!ok || !u?.active || !ROLES[u.role]) { log.warn({ username: body.username, ip: req.ip }, 'đăng nhập sai'); return fail(res, 401, 'invalid_credentials'); }
    attempts.delete(req.ip);
    const token = jwt.sign({ v: u.tokenVersion }, config.JWT_SECRET, { subject: String(u._id), expiresIn: '8h' });
    res.cookie('token', token, { ...cookie, maxAge: 8 * 3600000 }).json(profile(u));
    } finally {loginActive--;}
  }));
  r.post('/auth/logout',wrap(async(req,res)=>{
    // Logout intentionally invalidates all sessions for this account. Merely
    // clearing the browser cookie leaves copied tokens valid for eight hours.
    // An absent/expired token still gets an idempotent cookie clear.
    const u=await userFromRequest(req);
    if(u){
      const updated=await User.findOneAndUpdate({_id:u._id,tokenVersion:u.tokenVersion},{$inc:{tokenVersion:1}});
      if(updated){
        bus.emit('revoke',u.username);
        await recordAudit('user.logout_all',u.username,u.username);
      }
    }
    return res.clearCookie('token',cookie).status(204).end();
  }));
  r.get('/auth/me', authenticate, (req, res) => res.json(profile(req.user)));


  r.use('/owner/users',authenticate,ownerOnly,usersRouter());
  r.post('/owner/password',authenticate,ownerOnly,userMutation(async(req,res)=>{
    const b=z.object({currentPassword:bcryptInput,newPassword:password}).strict().parse(req.body);
    if(!(await bcrypt.compare(b.currentPassword,req.user.passwordHash)))return fail(res,403,'invalid_current_password');
    if(b.currentPassword===b.newPassword)return fail(res,400,'password_unchanged');
    const updated=await User.findOneAndUpdate({_id:req.user._id,active:true,role:'admin',username:config.ADMIN_USER,
      tokenVersion:req.user.tokenVersion},{$set:{passwordHash:await hash(b.newPassword)},$inc:{tokenVersion:1}});
    if(!updated)return fail(res,409,'session_changed');
    bus.emit('revoke',req.user.username);
    await recordAudit('owner.password_change',req.user.username,req.user.username);
    return res.clearCookie('token',cookie).status(204).end();
  }));

  // Backward-compatible legacy paths obey the same owner-only authorization
  // and cannot be used to create another administrator or disable the owner.
  r.use('/users',authenticate,ownerOnly,usersRouter({legacy:true}));
  return r;
}


// Password hashing is CPU intensive. Bound all owner account mutations to
// one in flight plus a small fixed budget, independent of potential IP spoofing.
let userBusy=false,userWindow=0,userBudget=0;
const userMutation=fn=>wrap(async(req,res,next)=>{
  const now=Date.now();
  if(now-userWindow>=60000){userWindow=now;userBudget=0;}
  if(userBusy||userBudget>=12)return fail(res,429,'too_many_attempts');
  userBusy=true;userBudget++;
  try{return await fn(req,res,next);}finally{userBusy=false;}
});

function usersRouter({legacy=false}={}) {
  const r=express.Router();
  const safe=async()=>await User.find({},'username role active createdAt updatedAt').sort('username').limit(100).lean();
  r.get('/',wrap(async(_req,res)=>{
    const users=(await safe()).map(userView);
    return res.json(legacy?users:{users});
  }));
  r.post('/',userMutation(async(req,res)=>{
    const b=z.object({username,password,role:managedRole}).strict().parse(req.body);
    if(b.username===config.ADMIN_USER)return fail(res,409,'username_taken');
    if(await User.countDocuments()>=100)return fail(res,409,'user_limit');
    let u;try{u=await User.create({username:b.username,role:b.role,passwordHash:await hash(b.password)});}
    catch(e){if(e.code===11000)return fail(res,409,'username_taken');throw e;}
    await recordAudit('user.create',req.user.username,b.username);
    return legacy?res.status(201).end():res.status(201).json({user:userView(u)});
  }));
  async function mutate(req,res,change){
    const name=username.parse(req.params.id);
    if(name===config.ADMIN_USER)return fail(res,409,'cannot_edit_owner');
    const set={...change};
    if(set.password!==undefined){set.passwordHash=await hash(set.password);delete set.password;}
    const u=await User.findOneAndUpdate({username:name},{$set:set,$inc:{tokenVersion:1}},{returnDocument:'after'}).lean();
    if(!u)return fail(res,404,'user_not_found');
    bus.emit('revoke',name);
    await recordAudit(change.password!==undefined?'user.password_reset':'user.update',req.user.username,name);
    return legacy?res.status(204).end():res.json({user:userView(u)});
  }
  r.patch('/:id',userMutation(async(req,res)=>{
    const fields={role:managedRole,active:z.boolean(),...(legacy?{password}:{})};
    const change=z.object(fields).partial().strict().refine(x=>Object.keys(x).length>0).parse(req.body);
    return mutate(req,res,change);
  }));
  if(!legacy)r.post('/:id/password',userMutation(async(req,res)=>mutate(req,res,z.object({password}).strict().parse(req.body))));
  return r;
}
