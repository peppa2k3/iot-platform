import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandJournal, createCommandHandler, validateCommand } from '../command-protocol.js';

const BOOT = '11111111-1111-4111-8111-111111111111';
const NEW_BOOT = '22222222-2222-4222-8222-222222222222';
const ID = '33333333-3333-4333-8333-333333333333';
const ID2 = '44444444-4444-4444-8444-444444444444';
const ID3 = '55555555-5555-4555-8555-555555555555';
const ID4 = '66666666-6666-4666-8666-666666666666';
const ID5 = '77777777-7777-4777-8777-777777777777';
const START = Date.parse('2026-03-01T00:00:00.000Z');
const iso = n => new Date(n).toISOString();
function command(overrides = {}) {
  return { protocolVersion: 2, bootId: BOOT, id: ID, target: 'lock', state: true,
    issuedAt: iso(START), expiresAt: iso(START + 15000), ...overrides };
}
function harness(t, { maxEntries = 64, fake } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'iot-agent-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = START, runs = 0;
  const clock = () => now;
  const task = async () => { runs++; return fake?.(); };
  const journal = new CommandJournal(dir, { maxEntries, clock });
  const make = () => createCommandHandler({ journal: new CommandJournal(dir, { maxEntries, clock }), tasks: new Map([['lock', task], ['shutdown', task]]), clock });
  return { dir, journal, make, handler: make(), runs: () => runs, move: value => { now = value; } };
}
const opts = { bootId: BOOT };

test('validation fails closed on malformed, stale, too-long, future and incorrect-session messages', () => {
  assert.equal(validateCommand(command(), BOOT, START), null);
  for (const changes of [
    { id: '../path' }, { protocolVersion: 1 }, { bootId: NEW_BOOT }, { state: 'true' },
    { state: false }, { target: 'arbitrary' }, { expiresAt: iso(START) },
    { expiresAt: iso(START + 20_001) }, { expiresAt: '2026-03-01T00:00:15Z' },
    { issuedAt: iso(START + 3000) }, { issuedAt: '2026-02-30T00:00:00.000Z' },
  ]) assert.ok(validateCommand(command(changes), BOOT, START), JSON.stringify(changes));
  assert.equal(validateCommand(command(), BOOT, START + 15000), 'expired');
});

test('no retained, stale session or invalid command can run simulated action', async t => {
  const h = harness(t);
  assert.equal(await h.handler(command(), { ...opts, retained: true }), null);
  assert.equal(await h.handler(command(), { bootId: NEW_BOOT }), null);
  assert.equal((await h.handler(command({ target: 'app:unknown' }), opts)).error, 'not_allowed');
  h.move(START + 15000);
  assert.equal((await h.handler(command(), opts)).error, 'expired');
  assert.equal(h.runs(), 0);
});

test('concurrent duplicate and lost ACK after successful actuation return same result, once', async t => {
  const h = harness(t);
  const [a, b] = await Promise.all([h.handler(command(), opts), h.handler(command(), opts)]);
  assert.deepEqual(a, b); assert.equal(a.ok, true); assert.equal(h.runs(), 1);
  const restarted = h.make();
  assert.equal((await restarted(command(), opts)).ok, true);
  assert.equal(h.runs(), 1);
  assert.equal((await restarted(command({ target: 'shutdown' }), opts)).error, 'id_conflict');
});

test('interrupted intent survives restart and cannot execute again', async t => {
  const h = harness(t);
  assert.equal(h.journal.claim(command()), null);
  assert.equal((await h.make()(command(), opts)).error, 'outcome_unknown');
  assert.equal(h.runs(), 0);
  assert.equal((await h.make()(command({ bootId: NEW_BOOT }), { bootId: NEW_BOOT })).error, 'id_conflict');
});

test('journal full fails closed; expiration + grace releases capacity, old commands remain stale', async t => {
  const h = harness(t, { maxEntries: 1 });
  assert.equal((await h.handler(command(), opts)).ok, true);
  assert.equal((await h.handler(command({ id: ID2, target: 'shutdown' }), opts)).error, 'journal_full');
  h.move(START + 75_001);
  const newCmd = command({ id: ID2, issuedAt: iso(START + 75_001), expiresAt: iso(START + 90_001) });
  assert.equal((await h.handler(newCmd, opts)).ok, true);
  assert.equal((await h.handler(command(), opts)).error, 'expired');
  assert.equal(h.runs(), 2);
});
test('failed action remains terminal, never auto-executes again', async t => {
  const h = harness(t, { fake: () => { throw new Error('simulated'); } });
  assert.equal((await h.handler(command(), opts)).error, 'exec_failed');
  assert.equal((await h.make()(command(), opts)).error, 'exec_failed');
  assert.equal(h.runs(), 1);
});
test('corrupt journal and large clock rollback fail closed without actuation', async t => {
  const h = harness(t);
  writeFileSync(join(h.dir, ID + '.intent.json'), '{');
  assert.equal((await h.handler(command(), opts)).error, 'journal_unavailable');
  h.move(START - 1001);
  assert.equal((await h.handler(command({ id: ID2 }), opts)).error, 'clock_rollback');
  assert.equal(h.runs(), 0);
});

test('durable order rejects unseen older or equal-time IDs without affecting other targets or known duplicates', async t => {
  const h = harness(t);
  const confirmed = command({ issuedAt: iso(START - 1000), expiresAt: iso(START + 14_000) });
  assert.equal((await h.handler(confirmed, opts)).ok, true);
  const newer = command({ id: ID2, issuedAt: iso(START + 1000), expiresAt: iso(START + 16000) });
  assert.equal((await h.handler(newer, opts)).ok, true);
  // Reopen journal: no reliance on an in-memory high-water mark.
  const restarted = h.make();
  assert.equal((await restarted(command({ id: ID3 }), opts)).error, 'superseded');
  assert.equal((await restarted(command({ ...newer, id: ID4 }), opts)).error, 'superseded');
  assert.equal((await restarted(confirmed, opts)).ok, true);
  assert.equal((await restarted(command({ id: ID5, target: 'shutdown' }), opts)).ok, true);
  assert.equal(h.runs(), 3);
});

test('pending newer durable intent blocks delayed older action after interruption', async t => {
  const h = harness(t);
  const newer = command({ id: ID2, issuedAt: iso(START + 1000), expiresAt: iso(START + 16000) });
  assert.equal(h.journal.claim(newer), null);
  const restarted = h.make();
  assert.equal((await restarted(command(), opts)).error, 'superseded');
  assert.equal((await restarted(newer, opts)).error, 'outcome_unknown');
  assert.equal(h.runs(), 0);
});
