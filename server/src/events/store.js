import { and, eq, sql } from 'drizzle-orm';
import { withoutSecrets } from '../city/events.js';
import { fingerprint, seal } from '../crypto.js';
import { inTransaction } from '../db/drizzle.js';
import { events, jobs, runs } from '../db/schema.js';

/** Lower runs first (V3 §4). */
const PRIORITY = /** @type {Record<string, number>} */ ({
  BANK_JOINED: 0, RUN_STARTED: 0, RUN_ENDED: 0,
  FREEZE_LAPSED: 10,
  RULE_CHANGE: 20, ACTION_RESULT: 20,
  TRANSFER_SEEN: 30,
  MESSAGE: 40, CALLER_UPDATE: 40,
});

/** @param {import('../city/events.js').CityEvent} event */
function serialKey(event) {
  if (event.kind === 'BANK_JOINED') return `bank:${event.bank}`;
  if (event.kind === 'RUN_STARTED' || event.kind === 'RUN_ENDED') return 'run';
  return null;
}

/**
 * Save an event and its job together. Returns only after the commit.
 * @param {{ pool: import('pg').Pool, instance: string, dataKey: Buffer }} deps
 */
export function createEventStore({ pool, instance, dataKey }) {
  /**
   * @param {import('../city/events.js').CityEvent} received
   * @returns {Promise<'saved' | 'duplicate' | 'conflict'>}
   */
  return (received) => inTransaction(pool, async (tx) => {
    const event = withoutSecrets(received);
    const print = fingerprint(dataKey, event);
    const runId = await internalRun(tx, instance, event.run_id);

    const [saved] = await tx.insert(events).values({
      runId, n: event.n, kind: event.kind, cityAt: new Date(event.at),
      payload: seal(dataKey, event), fingerprint: print,
    }).onConflictDoNothing({ target: [events.runId, events.n] }).returning({ id: events.id });

    if (!saved) {
      const same = and(eq(events.runId, runId), eq(events.n, event.n));
      const [first] = await tx.select({ fingerprint: events.fingerprint }).from(events).where(same);
      if (first.fingerprint === print) return 'duplicate';
      await tx.update(events).set({ conflict: true }).where(same);
      return 'conflict';
    }

    await tx.insert(jobs).values({
      runId, eventId: saved.id, kind: event.kind,
      serialKey: serialKey(event), priority: PRIORITY[event.kind] ?? 90,
    });
    await tx.execute(sql`select pg_notify('jobs', '')`);
    return 'saved';
  });
}
/** @typedef {ReturnType<typeof createEventStore>} SaveEvent */

/** @param {import('../db/drizzle.js').Db} tx @param {string} instance @param {string} cityRunId */
async function internalRun(tx, instance, cityRunId) {
  const find = () => tx.select({ id: runs.id }).from(runs)
    .where(and(eq(runs.instance, instance), eq(runs.cityRunId, cityRunId)));
  const [known] = await find();
  if (known) return known.id;
  await tx.insert(runs).values({ instance, cityRunId }).onConflictDoNothing();
  return (await find())[0].id;
}
