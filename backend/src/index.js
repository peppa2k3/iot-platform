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
import { startCredentialRegistry } from './provisioner.js';

const serveUi=process.argv.includes('--serve-ui');
if(serveUi&&!config.REAL_DEPLOYMENT)throw new Error('The combined real image requires REAL_DEPLOYMENT=true');
await connectDb();
await Promise.all([Command.init(), Audit.init(), Device.init(), Telemetry.init()]);
await bootstrapAdmin();
await startAlerts();
await startCredentialRegistry();
const client = startMqtt();
const server = createApp(client,{serveUi}).listen(config.PORT, () => log.info('api ready'));
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.maxConnections = 96;
server.keepAliveTimeout = 5000;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
  server.close(); server.closeAllConnections();
  await client.endAsync(); await client.drainPresence(); await mongoose.disconnect(); process.exit(0);
});
