import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { CityError } from '../src/city/client.js';
import { createHandlers } from '../src/events/handlers.js';
import { createQueue } from '../src/events/queue.js';
import { createReplay } from '../src/events/replay.js';
import { createEventStore } from '../src/events/store.js';
import { startWorker } from '../src/events/worker.js';
import { createLogger } from '../src/log.js';
import { skip, testDatabase } from './helpers/database.js';
import { event, joined } from './helpers/events.js';

const KINDS = ['BANK_JOINED', 'RUN_STARTED', 'RUN_ENDED', 'MESSAGE'];
const dataKey = randomBytes(32);

/** @param {import('node:test').TestContext} t */
async function setup(t, instance = 'runner-1') {
  const pool = await testDatabase(t);
  /** @type {string[]} */
  const lines = [];
  const log = createLogger('worker', (line) => lines.push(line));
  const saveEvent = createEventStore({ pool, instance, dataKey });
  const queue = createQueue({ pool, instance });
  const count = async (/** @type {string} */ from) =>
    Number((await pool.query(`SELECT count(*) FROM ${from}`)).rows[0].count);
  return { pool, log, lines, saveEvent, queue, count };
}

/** @param {() => Promise<unknown>} check */
async function until(check) {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('timed out');
}

/** @param {Partial<import('../src/city/client.js').CityClient>} methods */
const fakeCity = (methods) => /** @type {import('../src/city/client.js').CityClient} */ (methods);

test('ingress: auth, shape, size, connection check, failure and private logs', { skip }, async (t) => {
  const { pool, log, lines, saveEvent, count } = await setup(t);
  let broken = false;
  const server = createApp({
    log, checkReady: async () => {},
    ingress: {
      cityKey: 'KEY',
      saveEvent: async (e) => {
        if (broken) throw new Error('down');
        return saveEvent(e);
      },
    },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const post = async (/** @type {unknown} */ body, auth = 'Bearer KEY') => (await fetch(`http://127.0.0.1:${port}/events`, {
    method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })).status;

  const message = event(1, { text: 'call 01700000000' });
  assert.equal(await post(message, 'Bearer WRONG'), 401);
  assert.equal(await post(message, ''), 401);
  assert.equal(await post('{'), 400);
  assert.equal(await post({ ...message, n: 'x' }), 400);
  assert.equal(await post({ ...message, text: 'x'.repeat(1100000) }), 413);
  assert.equal(await post(event(0, { run_id: 'R-0', kind: 'CONNECTION_CHECK' })), 200);
  broken = true;
  assert.equal(await post(message), 503);
  broken = false;
  assert.equal(await count('runs'), 0);

  assert.equal(await post(message), 200);
  assert.equal(await post(event(2, { kind: 'SOMETHING_NEW' })), 200);
  assert.equal(await count('events'), 2);
  const stored = await pool.query('SELECT payload FROM events');
  assert.ok(stored.rows.every((row) => !row.payload.includes('01700000000')));
  assert.doesNotMatch(lines.join(''), /01700000000|KEY|WRONG/);
});

test('duplicates, simultaneous copies and conflicts have one effect', { skip }, async (t) => {
  const { saveEvent, count } = await setup(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => saveEvent(joined(1))));
  assert.equal(results.filter((r) => r === 'saved').length, 1);
  assert.equal(results.filter((r) => r === 'duplicate').length, 7);
  assert.equal(await saveEvent(joined(1, 'NEON')), 'conflict');
  assert.equal(await count('runs'), 1);
  assert.equal(await count('events'), 1);
  assert.equal(await count('jobs'), 1);
  assert.equal(await count('events WHERE conflict'), 1);
});

test('an event without its job is never committed', { skip }, async (t) => {
  const { pool, saveEvent, count } = await setup(t);
  await pool.query('ALTER TABLE jobs ADD CONSTRAINT refuse CHECK (false)');
  await assert.rejects(saveEvent(joined(1)));
  assert.equal(await count('events'), 0);
});

test('the same R-1 from two City servers stays apart', { skip }, async (t) => {
  const first = await setup(t);
  const other = createEventStore({ pool: first.pool, instance: 'runner-2', dataKey });
  await first.saveEvent(joined(1));
  assert.equal(await other(joined(1)), 'saved');
  assert.equal(await first.count('runs'), 2);
  const queue = createQueue({ pool: first.pool, instance: 'runner-2' });
  assert.ok(await queue.claim(KINDS));
  assert.equal(await queue.claim(KINDS), null);
});

test('queue: priority, one claim each, serial keys, unknown kinds', { skip }, async (t) => {
  const { queue, saveEvent, count } = await setup(t);
  await saveEvent(event(1));
  await saveEvent(event(2, { kind: 'SOMETHING_NEW' }));
  await saveEvent(event(3, { kind: 'RUN_STARTED' }));
  await saveEvent(event(4, { kind: 'RUN_ENDED' }));
  const claimed = (await Promise.all(Array.from({ length: 6 }, () => queue.claim(KINDS)))).filter((j) => j !== null);
  // Simultaneous claims may come back empty, but never hand out a job twice or out of order.
  assert.equal(new Set(claimed.map((j) => j.id)).size, claimed.length);
  assert.ok(!claimed.some((j) => j.kind === 'RUN_ENDED'));
  for (let job = await queue.claim(KINDS); job; job = await queue.claim(KINDS)) claimed.push(job);
  assert.deepEqual(claimed.map((j) => j.kind).sort(), ['MESSAGE', 'RUN_STARTED']);
  for (const job of claimed) await queue.done(job);
  assert.equal((await queue.claim(KINDS))?.kind, 'RUN_ENDED');
  assert.equal(await count(`jobs WHERE kind = 'SOMETHING_NEW' AND status = 'READY'`), 1);
});

test('a dead worker loses its lease and cannot finish the job afterwards', { skip }, async (t) => {
  const { pool, queue, saveEvent, count } = await setup(t);
  await saveEvent(joined(1));
  const dead = await queue.claim(KINDS);
  assert.ok(dead);
  assert.equal(await queue.claim(KINDS), null);
  await pool.query(`UPDATE jobs SET leased_until = now() - interval '1 second'`);
  const taken = await queue.claim(KINDS);
  assert.equal(taken?.id, dead.id);
  await queue.done(dead);
  assert.equal(await count(`jobs WHERE status = 'RUNNING'`), 1);
});

test('banks connect through outages once, and the run follows its events', { skip }, async (t) => {
  const { pool, log, lines, queue, saveEvent, count } = await setup(t);
  /** @type {string[]} */
  const calls = [];
  const city = fakeCity({
    async connectBank(run, bank, token) {
      calls.push([run, bank, token].join());
      if (bank === 'NEON' && calls.filter((c) => c.includes('NEON')).length === 1) throw new CityError('NO_ANSWER');
      if (bank === 'SKY') throw new CityError('TOKEN_INVALID', 403);
      return { bank, connected: true };
    },
  });
  for (const e of [joined(1), joined(2, 'NEON'), joined(3, 'SKY'), event(4, {
    kind: 'RUN_STARTED', starts_at: '2027-01-01T22:50:00+06:00', ends_at: '2027-01-01T23:55:00+06:00', seconds_per_minute: 9,
  })]) await saveEvent(e);
  const worker = startWorker({ queue, handlers: createHandlers({ pool, city, dataKey }), log, pollMs: 50 });
  t.after(() => worker.stop());
  await until(async () => await count(`jobs WHERE status IN ('DONE', 'FAILED')`) === 4);

  assert.deepEqual(calls.sort(), ['R-1,BCB,token-BCB', 'R-1,NEON,token-NEON', 'R-1,NEON,token-NEON', 'R-1,SKY,token-SKY']);
  const banks = await pool.query('SELECT bank, status FROM bank_connections ORDER BY bank');
  assert.deepEqual(banks.rows.map((r) => r.bank + r.status), ['BCBCONNECTED', 'NEONCONNECTED', 'SKYFAILED']);
  const run = (await pool.query('SELECT * FROM runs')).rows[0];
  assert.equal(run.status, 'RUNNING');
  assert.equal(run.seconds_per_minute, 9);
  assert.equal(run.ends_at.toISOString(), '2027-01-01T17:55:00.000Z');
  await saveEvent(event(5, { kind: 'RUN_ENDED' }));
  await until(async () => await count(`runs WHERE status = 'ENDED'`) === 1);
  assert.doesNotMatch(lines.join(''), /token-/);
});

test('a job repeated after a crash does not connect twice', { skip }, async (t) => {
  const { pool, queue, saveEvent } = await setup(t);
  let calls = 0;
  const handlers = createHandlers({
    pool, dataKey, city: fakeCity({ connectBank: async (_run, bank) => { calls += 1; return { bank, connected: true }; } }),
  });
  await saveEvent(joined(1));
  const job = await queue.claim(KINDS);
  assert.ok(job);
  await handlers.BANK_JOINED(job);
  await handlers.BANK_JOINED(job);
  assert.equal(calls, 1);
});

test('replay starts at the first gap and stops for a run the City forgot', { skip }, async (t) => {
  const { pool, log, lines, saveEvent, count } = await setup(t);
  /** @type {[string, number][]} */
  const asked = [];
  const city = fakeCity({
    async readInbox(run, after) {
      asked.push([run, after]);
      if (run === 'R-2') throw new CityError('RUN_NOT_FOUND', 404);
      return [joined(2, 'NEON'), event(3), event(4)];
    },
  });
  const replay = createReplay({ pool, instance: 'runner-1', city, saveEvent, log });
  for (const e of [joined(1), event(4), joined(1, 'BCB', { run_id: 'R-2' })]) await saveEvent(e);
  await replay();
  await replay();
  assert.deepEqual(asked.filter(([run]) => run === 'R-1'), [['R-1', 1], ['R-1', 4]]);
  assert.equal(asked.filter(([run]) => run === 'R-2').length, 1);
  assert.equal(await count('events'), 5);
  assert.equal(await count(`runs WHERE status = 'GONE'`), 1);
  assert.match(lines.join(''), /RUN_NOT_FOUND/);
});
