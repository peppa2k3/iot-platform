import pino from 'pino';
import { EventEmitter } from 'node:events';
import { config } from './config.js';
export const log = pino({ level: config.LOG_LEVEL });
export const bus = new EventEmitter().setMaxListeners(100);
