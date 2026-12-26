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
  COOKIE_SECURE: z.enum(['true','false']).default('true').transform(v => v === 'true'),
}).superRefine((v, ctx) => {
  if (!v.MONGO_URL && !v.MONGO_PASSWORD) ctx.addIssue({code:'custom',path:['MONGO_PASSWORD'],message:'required'});
}).safeParse(process.env);
if (!env.success) throw new Error('Invalid environment: ' + [...new Set(env.error.issues.map(e => e.path.join('.')))].join(', '));
export const config = env.data;
