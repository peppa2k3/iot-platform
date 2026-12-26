import mongoose from 'mongoose';
import { log } from './core.js';

// Fixed storage budget even during a busy incident. Never save raw request/payload/secrets.
const schema = new mongoose.Schema({
  at: { type:Date, default:Date.now }, action:String, actor:String, subject:String,
  commandId:String, target:String,
}, { capped:{size:4*1024*1024,max:8192}, versionKey:false });
schema.index({at:-1,_id:-1});
export const Audit = mongoose.model('Audit',schema);
export async function recordAudit(action,actor,subject,details={}) {
  try { await Audit.create({action,actor,subject,commandId:details.commandId,target:details.target}); }
  catch (err) { log.error({action,errorType:err.name},'audit write failed'); }
}
