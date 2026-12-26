import mongoose from 'mongoose';
import { config } from './config.js';
import { log } from './core.js';
import { Command } from './commands.js';
import { Audit } from './audit.js';
import { connectDb, Device, Telemetry } from './db.js';
import { startMqtt } from './mqtt.js';
import { bootstrapAdmin } from './auth.js';
import { startAlerts } from './alerts.js';
import { createApp } from './api.js';

await connectDb();
await Promise.all([Command.init(), Audit.init(), Device.init(), Telemetry.init()]);
await bootstrapAdmin();
await startAlerts();
const client = startMqtt();
const server = createApp(client).listen(config.PORT, () => log.info('api ready'));
server.requestTimeout = 15000;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  server.close(); server.closeAllConnections();
  await client.endAsync(); await mongoose.disconnect(); process.exit(0);
});
