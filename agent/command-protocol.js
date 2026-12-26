import { mkdirSync, readdirSync, readFileSync, openSync, writeFileSync, fsyncSync, closeSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TARGET = /^(lock|shutdown|app:[a-z0-9-]{1,24})$/;
const MAX_TTL_MS = 20_000;
const MAX_FUTURE_SKEW_MS = 2_000;
const RETENTION_MS = 60_000;
const MAX_ENTRIES = 64;
const MIN_CLOCK_MS = 1_700_000_000_000;
const reject = error => ({ ok: false, error });

function timestamp(str) {
  if (typeof str !== 'string') return NaN;
  const ms = Date.parse(str);
  return Number.isFinite(ms) && new Date(ms).toISOString() === str ? ms : NaN;
}

export function validateCommand(data, bootId, now) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !UUID.test(data.id ?? '')) return 'invalid_id';
  if (data.protocolVersion !== 2 || !UUID.test(bootId ?? '') || data.bootId !== bootId) return 'invalid_session';
  if (data.state !== true || typeof data.target !== 'string' || !TARGET.test(data.target)) return 'not_allowed';
  const issued = timestamp(data.issuedAt), expires = timestamp(data.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued || expires - issued > MAX_TTL_MS) return 'invalid_expiry';
  if (now < MIN_CLOCK_MS || issued > now + MAX_FUTURE_SKEW_MS || expires <= now) return 'expired';
  return null;
}

/*
 * Two immutable files per command: intent durably recorded BEFORE actuation,
 * then outcome. Never repeat an intent with missing/corrupt outcome, even
 * after restarting. A lost ACK is not proof a physical action failed.
 * Capacity bounds fail closed; files are never pruned before their TTL plus
 * grace. Keep this directory local to the one device, not on a network share.
 */
export class CommandJournal {
  constructor(dir, { maxEntries = MAX_ENTRIES, clock = Date.now } = {}) {
    this.dir = dir; this.maxEntries = maxEntries; this.clock = clock;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  path(id, kind) { return join(this.dir, `${id}.${kind}.json`); }
  read(id, kind) {
    try { return JSON.parse(readFileSync(this.path(id, kind), 'utf8')); }
    catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new Error('journal_corrupt');
    }
  }
  write(id, kind, data) {
    const fd = openSync(this.path(id, kind), 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(data)); fsyncSync(fd); }
    finally { closeSync(fd); }
  }
  prune(cmd) {
    const files = readdirSync(this.dir).filter(n => /^[0-9a-f-]{36}\.intent\.json$/.test(n));
    let live = 0, superseded = false;
    const now = this.clock(), issued = timestamp(cmd.issuedAt);
    for (const n of files) {
      const id = n.slice(0, 36);
      const record = this.read(id, 'intent');
      if (!record || !UUID.test(record.bootId ?? '') || !TARGET.test(record.target ?? '') ||
          record.state !== true || !Number.isFinite(record.issued) || !Number.isFinite(record.expires) ||
          record.expires <= record.issued || record.expires - record.issued > MAX_TTL_MS) throw new Error('journal_corrupt');
      if (record.expires + RETENTION_MS <= now) {
        // Remove outcome first. A failure leaves an intent, never a replayable
        // orphan outcome. Multi-instance startup is unsupported.
        rmSync(this.path(id, 'result'), { force: true });
        rmSync(this.path(id, 'intent'), { force: true });
      } else {
        live++;
        // Include pending/unknown intents; the operation may already have
        // occurred. Grace exceeds TTL, keeping newer relevant intents.
        if (record.bootId === cmd.bootId && record.target === cmd.target && record.issued >= issued) superseded = true;
      }
    }
    return { live, superseded };
  }
  claim(cmd) {
    const previous = this.read(cmd.id, 'intent');
    if (previous) {
      if (previous.target !== cmd.target || previous.state !== cmd.state || previous.bootId !== cmd.bootId
        || previous.expires !== timestamp(cmd.expiresAt) || previous.issued !== timestamp(cmd.issuedAt)) return reject('id_conflict');
      const result = this.read(cmd.id, 'result');
      if (typeof result?.ok === 'boolean') return result.ok ? { ok: true } : reject(result.error === 'expired' ? 'expired' : 'exec_failed');
      return reject('outcome_unknown');
    }
    const recent = this.prune(cmd);
    if (recent.superseded) return reject('superseded');
    if (recent.live >= this.maxEntries) return reject('journal_full');
    try {
      this.write(cmd.id, 'intent', { bootId: cmd.bootId, target: cmd.target, state: cmd.state,
        issued: timestamp(cmd.issuedAt), expires: timestamp(cmd.expiresAt) });
    } catch (e) {
      if (e.code === 'EEXIST') return reject('outcome_unknown');
      throw e;
    }
    return null;
  }
  complete(id, result) {
    this.write(id, 'result', result);
  }
}

export function createCommandHandler({ journal, tasks, clock = Date.now }) {
  const inFlight = new Map();
  let lastNow = 0;
  // Each accepted request is bound to its fresh connection, never another.
  return async function handle(data, { bootId, retained = false }) {
    if (!data || typeof data.id !== 'string' || !UUID.test(data.id)) return null;
    if (retained || data.bootId !== bootId) return null;
    const ack = result => ({ id: data.id, bootId, ...result });
    const now = clock();
    if (now < lastNow - 1000) return ack(reject('clock_rollback'));
    lastNow = Math.max(lastNow, now);
    const invalid = validateCommand(data, bootId, now);
    if (invalid) return ack(reject(invalid));
    const task = tasks.get(data.target);
    if (!task) return ack(reject('not_allowed'));
    const pending = inFlight.get(data.id);
    const signature = JSON.stringify([data.bootId, data.target, data.state, data.issuedAt, data.expiresAt]);
    if (pending) return ack(pending.signature === signature ? await pending.result : reject('id_conflict'));
    try {
      const known = journal.claim(data);
      if (known) return ack(known);
    } catch { return ack(reject('journal_unavailable')); }
    // The write-before-actuation claim may take time. Recheck expiry directly
    // before starting the local operation (a process may finish after TTL).
    const result = (async () => {
      let outcome;
      if (validateCommand(data, bootId, clock())) outcome = reject('expired');
      else {
        try { await task(); outcome = { ok: true }; }
        catch { outcome = reject('exec_failed'); }
      }
      try { journal.complete(data.id, outcome); }
      catch { return reject('outcome_unknown'); }
      return outcome;
    })();
    inFlight.set(data.id, { signature, result });
    try { return ack(await result); }
    finally { inFlight.delete(data.id); }
  };
}
