import { z } from 'zod';

const env = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Use raw credentials in driver options, not string interpolation in a URI.
  MONGO_HOST: z.string().regex(/^[a-zA-Z0-9.-]+$/).default('mongo'),
  MONGO_PORT: z.coerce.number().int().min(1).max(65535).default(27017),
  MONGO_DB: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/).default('iot'),
  MONGO_USER: z.string().min(1).default('iot_app'), MONGO_PASSWORD: z.string().min(1).optional(),
  MONGO_URL: z.string().regex(/^mongodb(?:\+srv)?:\/\//).optional(),
  MQTT_URL: z.string().url().refine(s => /^(mqtt|mqtts):\/\//.test(s)),
  MQTT_PASSWORD: z.string().min(8),
  OFFLINE_AFTER_SEC: z.coerce.number().int().min(10).max(3600).default(30),
  RETENTION_DAYS: z.coerce.number().int().min(1).max(730).default(30),
  LOG_LEVEL: z.enum(['fatal','error','warn','info','debug','trace','silent']).default('info'),
  TELEGRAM_BOT_TOKEN: z.string().default(''), TELEGRAM_CHAT_ID: z.string().default(''),
  JWT_SECRET: z.string().min(32), ADMIN_USER: z.string().default('admin'), ADMIN_PASSWORD: z.string().optional(),
  REAL_DEPLOYMENT: z.enum(['true','false']).default('false').transform(v=>v==='true'),
  SITE_ORIGIN: z.string().url().optional(),
  DEVICE_IDS: z.string().default(''),
  PC_CONTROL_ENABLED: z.enum(['true','false']).default('false').transform(v=>v==='true'),
  COOKIE_SECURE: z.enum(['true','false']).default('true').transform(v => v === 'true'),
}).superRefine((v, ctx) => {
  if (!v.MONGO_URL && !v.MONGO_PASSWORD) ctx.addIssue({code:'custom',path:['MONGO_PASSWORD'],message:'required'});
  if(v.REAL_DEPLOYMENT){
    const issue=(path)=>ctx.addIssue({code:'custom',path:[path],message:'unsafe real deployment configuration'});
    const origin=v.SITE_ORIGIN && URL.canParse(v.SITE_ORIGIN) ? new URL(v.SITE_ORIGIN) : null;
    if(!origin || origin.protocol!=='https:' || origin.origin!==v.SITE_ORIGIN || !v.COOKIE_SECURE)issue('SITE_ORIGIN');
    if(v.MONGO_URL || v.MONGO_USER!=='iot_app' || v.MONGO_DB!=='iot' || v.MONGO_HOST!=='infra-iot-platform-real-v1-mongo-1' || v.MONGO_PORT!==27017)issue('MONGO_HOST');
    if(v.MQTT_URL!=='mqtt://infra-iot-platform-real-v1-mosquitto-1:1883')issue('MQTT_URL');
    const strong=s=>typeof s==='string'&&s.length>=24&&new Set(s).size>=12;
    if(!strong(v.MONGO_PASSWORD))issue('MONGO_PASSWORD');
    if(!strong(v.MQTT_PASSWORD))issue('MQTT_PASSWORD');
    if(!/^[a-f0-9]{64,128}$/.test(v.JWT_SECRET)||new Set(v.JWT_SECRET).size<12)issue('JWT_SECRET');
    if(!/^[a-z0-9._-]{3,32}$/.test(v.ADMIN_USER)||['admin','root','owner','test','demo'].includes(v.ADMIN_USER))issue('ADMIN_USER');
    if(!strong(v.ADMIN_PASSWORD)||Buffer.byteLength(v.ADMIN_PASSWORD,'utf8')>72)issue('ADMIN_PASSWORD');
    if(new Set([v.ADMIN_PASSWORD,v.MONGO_PASSWORD,v.MQTT_PASSWORD,v.JWT_SECRET]).size<4)issue('ADMIN_PASSWORD');
    const ids=v.DEVICE_IDS.split(',');
    if(v.DEVICE_IDS && (ids.length>16 || new Set(ids).size!==ids.length || ids.some(id=>!(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(id))||id==='backend')))issue('DEVICE_IDS');
    if(v.PC_CONTROL_ENABLED)issue('PC_CONTROL_ENABLED');
  }
}).safeParse(process.env);
if (!env.success) throw new Error('Invalid environment: ' + [...new Set(env.error.issues.map(e => e.path.join('.')))].join(', '));
export const config = env.data;
export const realDeviceIds = new Set(config.DEVICE_IDS.split(',').filter(Boolean));
