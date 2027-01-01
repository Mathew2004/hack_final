import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createHandlers } from '../../src/events/handlers.js';
import { createQueue } from '../../src/events/queue.js';
import { createEventStore } from '../../src/events/store.js';
import { createLogger } from '../../src/log.js';
import { createCaseHandlers } from '../../src/work/handlers.js';
import { createFakeCity } from './city.js';
import { testDatabase } from './database.js';

export const VICTIM = { customer: 'C-1', accounts: ['BC-1001'] };
/** An account that did nothing for months. */
export const asleep = [{ month: '2026-07', in: 5000, out: 4900, count: 2 }, { month: '2026-08', in: 5000, out: 4900, count: 2 }];

/** A whole system against the fake City, driven step by step. @param {import('node:test').TestContext} t @param {{ askModel?: any, policeReport?: { transfers: string[], amounts: string[] } }} [options] `policeReport` is what every file says */
export async function world(t, { askModel = null, policeReport } = {}) {
  const pool = await testDatabase(t);
  const fake = createFakeCity();
  const dataKey = randomBytes(32);
  /** @type {string[]} */
  const lines = [];
  const log = createLogger('worker', (line) => lines.push(line));
  const save = createEventStore({ pool, instance: 'test', dataKey });
  const queue = createQueue({ pool, instance: 'test' });
  const files = /** @type {any} */ ({ read: async () => ({ readable: Boolean(policeReport), police: Boolean(policeReport), text: 'GD', amounts: [], transfers: [], ...policeReport }), readDocument: async () => null });
  const start = () => ({ ...createHandlers({ pool, city: fake.city, dataKey }), ...createCaseHandlers({ pool, city: fake.city, dataKey, log, askModel, files }) });
  let handlers = start();
  let delivered = 0;
  const query = async (/** @type {string} */ sql, /** @type {any[]} */ values = []) => (await pool.query(sql, values)).rows;

  /** Save new events, keep the City clock where the test put it, and do all work that is due. */
  async function settle() {
    for (let round = 0; round < 60; round += 1) {
      for (; delivered < fake.state.events.length; delivered += 1) await save(fake.state.events[delivered]);
      await pool.query(`update events set received_at = now() - ($1::timestamptz - city_at) * (1.0 / 60) where kind <> 'BANK_JOINED'`, [fake.iso()]);
      await pool.query(`update jobs set run_at = now() where status = 'READY' and (kind <> 'LOOK' or run_at < now() + interval '0.3 seconds')`);
      const job = await queue.claim(Object.keys(handlers));
      if (!job) return;
      try {
        await handlers[job.kind](job);
        await queue.done(job);
      } catch (error) {
        const { code } = /** @type {{ code?: string }} */ (error);
        if (!code || !/^[A-Z_]+$/u.test(code)) throw error;
        await queue.retry(job, code);
      }
    }
    assert.fail('the work never settles');
  }
  /** Play some City minutes, one at a time. @param {number} minutes */
  async function play(minutes) {
    for (let i = 0; i < minutes; i += 1) {
      fake.pass(1);
      await pool.query(`update jobs set run_at = run_at - interval '1 second' where status = 'READY'`);
      await pool.query(`update actions set next_try_at = next_try_at - interval '5 seconds'`);
      // Lookups are cached for less than one City minute.
      handlers = start();
      await settle();
    }
  }
  fake.emit({ kind: 'RUN_STARTED', starts_at: fake.starts, ends_at: fake.ends, seconds_per_minute: 1 });
  await settle();
  return { pool, fake, query, settle, play, lines, dataKey, restart: () => { handlers = start(); } };
}
