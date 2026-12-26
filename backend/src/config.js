import { z } from 'zod';
export const config = z.object({
  PORT: z.coerce.number().default(3000),
  MONGO_URL: z.string().min(1),
  MQTT_URL: z.string().url(),
  MQTT_PASSWORD: z.string().min(8),
  OFFLINE_AFTER_SEC: z.coerce.number().int().min(10).default(30),
  RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  LOG_LEVEL: z.string().default('info'),
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_CHAT_ID: z.string().default(''),
  JWT_SECRET: z.string().min(32),
  ADMIN_USER: z.string().default('admin'),
  ADMIN_PASSWORD: z.string().optional(),
  COOKIE_SECURE: z.enum(['true', 'false']).default('true').transform(v => v === 'true'),
}).parse(process.env);
