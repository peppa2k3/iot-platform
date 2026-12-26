import { readFileSync, appendFileSync, statSync, renameSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { join } from 'node:path';
import mqtt from 'mqtt';

const dir = import.meta.dirname;
const read = f => readFileSync(join(dir, f), 'utf8');
const cfg = JSON.parse(read('config.json').replace(/^\uFEFF/, ''));
const logFile = join(dir, 'agent.log');
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try { if (statSync(logFile).size > 1e6) renameSync(logFile, logFile + '.1'); } catch {}
  try { appendFileSync(logFile, line + '\n'); } catch {}
}

// Whitelist cố định: server chỉ gửi TÊN tác vụ, không gửi đường dẫn hay tham số
const sys = exe => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe);
const run = (exe, args) => new Promise((ok, fail) =>
  execFile(sys(exe), args, { timeout: 8000, windowsHide: true }, e => e ? fail(e) : ok()));
const tasks = new Map();
const builtin = {
  lock: () => run('rundll32.exe', ['user32.dll,LockWorkStation']),
  shutdown: () => run('shutdown.exe', ['/s', '/t', '15']), // hủy bằng: shutdown /a
};
for (const name of cfg.allow ?? []) if (Object.hasOwn(builtin, name)) tasks.set(name, builtin[name]);
for (const [name, path] of Object.entries(cfg.apps ?? {})) {
  if (!/^[a-z0-9-]{1,24}$/.test(name)) throw Error(`Tên ứng dụng không hợp lệ: ${name}`);
  tasks.set(`app:${name}`, () => new Promise((ok, fail) => {
    const p = spawn(path, [], { detached: true, stdio: 'ignore', shell: false });
    p.once('error', fail);
    p.once('spawn', () => { p.unref(); ok(); });
  }));
}

const base = `iot/${cfg.id}`;
const client = mqtt.connect(`mqtts://${cfg.host}:8883`, {
  clientId: cfg.id, username: cfg.id, password: cfg.password, ca: read('ca.crt'),
  clean: true, reconnectPeriod: 5000, connectTimeout: 10000, queueQoSZero: false,
  will: { topic: `${base}/status`, payload: '{"online":false}', qos: 1, retain: true },
});
const send = (kind, data, opts) => client.connected && client.publish(`${base}/${kind}`, JSON.stringify(data), opts);
const heartbeat = () => send('telemetry', { tasks: [...tasks.keys()] });
const seen = new Map();

client.on('connect', () => {
  log('đã kết nối');
  client.subscribe(`${base}/cmd`, { qos: 1 }, e => e && log(`subscribe lỗi: ${e.message}`));
  send('status', { online: true }, { qos: 1, retain: true });
  heartbeat();
});
client.on('error', e => log(`mqtt: ${e.message}`));
setInterval(heartbeat, 10000);

client.on('message', async (_t, buf, packet) => {
  try {
    if (packet.retain) return;
    const { id, target, state } = JSON.parse(buf.toString());
    if (typeof id !== 'string' || id.length !== 36) return;
    if (!seen.has(id)) {
      const task = state === true ? tasks.get(target) : undefined;
      log(`lệnh ${String(target).slice(0, 40)} ${task ? 'chấp nhận' : 'TỪ CHỐI'}`);
      seen.set(id, task
        ? task().then(() => ({ ok: true }), e => { log(`lỗi: ${e.message}`); return { ok: false, error: 'exec_failed' }; })
        : Promise.resolve({ ok: false, error: 'not_allowed' }));
      if (seen.size > 100) seen.delete(seen.keys().next().value);
    }
    send('ack', { id, ...await seen.get(id) }, { qos: 1 });
  } catch (e) { log(`bỏ qua message: ${e.message}`); }
});
