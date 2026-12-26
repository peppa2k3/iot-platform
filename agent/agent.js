import { readFileSync, appendFileSync, statSync, renameSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { join, win32 } from 'node:path';
import mqtt from 'mqtt';
import { CommandJournal, createCommandHandler } from './command-protocol.js';
import { startAgentSession } from './mqtt-session.js';

const dir = import.meta.dirname;
const read = f => readFileSync(join(dir, f), 'utf8');
const cfg = JSON.parse(read('config.json').replace(/^\uFEFF/, ''));
if (typeof cfg.id !== 'string' || cfg.id === 'backend' || !/^[a-z0-9-]{3,32}$/.test(cfg.id) ||
    typeof cfg.host !== 'string' || !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/.test(cfg.host) ||
    typeof cfg.password !== 'string' || !cfg.password) throw Error('Cấu hình kết nối không hợp lệ');
const logFile = join(dir, 'agent.log');
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try { if (statSync(logFile).size > 1e6) renameSync(logFile, logFile + '.1'); } catch {}
  try { appendFileSync(logFile, line + '\n'); } catch {}
}

// No remote paths/arguments or arbitrary shell. Explicit local opt-in.
const sys = exe => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe);
const run = (exe, args) => new Promise((ok, fail) =>
  execFile(sys(exe), args, { timeout: 8000, windowsHide: true }, e => e ? fail(e) : ok()));
const tasks = new Map();
const builtin = {
  lock: () => run('rundll32.exe', ['user32.dll,LockWorkStation']),
  shutdown: () => run('shutdown.exe', ['/s', '/t', '15']),
};
if (cfg.enableActions === true && process.platform === 'win32') {
  for (const name of cfg.allow ?? []) if (Object.hasOwn(builtin, name)) tasks.set(name, builtin[name]);
  for (const [name, path] of Object.entries(cfg.apps ?? {})) {
    if (!/^[a-z0-9-]{1,24}$/.test(name) || typeof path !== 'string' ||
        !/^[A-Za-z]:\\/.test(path) || !win32.isAbsolute(path) || !/\.exe$/i.test(path)) {
      throw Error('Khai báo ứng dụng không hợp lệ');
    }
    tasks.set(`app:${name}`, () => new Promise((ok, fail) => {
      const p = spawn(path, [], { detached: true, stdio: 'ignore', shell: false });
      p.once('error', fail);
      p.once('spawn', () => { p.unref(); ok(); });
    }));
  }
  if (tasks.size > 20) throw Error('Tối đa 20 tác vụ được khai báo');
}
const base = `iot/${cfg.id}`;
const journal = new CommandJournal(join(dir, '.command-journal'));
const handle = createCommandHandler({ journal, tasks });
startAgentSession({
  connect: mqtt.connect, url: `mqtts://${cfg.host}:8883`, base, handle, tasks, log,
  options: { clientId: cfg.id, username: cfg.id, password: cfg.password, ca: read('ca.crt') },
});
