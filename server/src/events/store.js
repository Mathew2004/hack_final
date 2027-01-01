import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { withoutSecrets } from '../city/events.js';
import { fingerprint, seal } from '../crypto.js';
import { inTransaction } from '../db/drizzle.js';
import { actions, events, jobs, runs } from '../db/schema.js';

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
  // One person's messages are read in order, so a follow-up finds the case of the first one.
  if (event.kind === 'MESSAGE') return `customer:${/** @type {{ customer?: { id?: string } }} */ (event).customer?.id ?? ''}`;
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
    const print = fingerprint(dataKey, received);
    let run = await latestRun(tx, instance, received.run_id) ?? await addRun(tx, instance, received.run_id, 1);
    let first = await savedEvent(tx, run.id, received.n);
    if (first?.fingerprint === print) return 'duplicate';

    // A bank offers its token once, before the clock starts. A new token for a run that we
    // already know means that another runner counts from R-1 again, so start a new record.
    if (received.kind === 'BANK_JOINED' && (first || run.status !== 'JOINING')) {
      run = await addRun(tx, instance, received.run_id, run.generation + 1);
      first = undefined;
    }

    const event = withoutSecrets(received, await askedFor(tx, run.id, received));
    const [saved] = first ? [] : await tx.insert(events).values({
      runId: run.id, n: event.n, kind: event.kind, cityAt: new Date(event.at),
      payload: seal(dataKey, event), fingerprint: print,
    }).onConflictDoNothing({ target: [events.runId, events.n] }).returning({ id: events.id });

    if (!saved) {
      // Saved before, or by another request a moment ago.
      first ??= await savedEvent(tx, run.id, event.n);
      if (first?.fingerprint === print) return 'duplicate';
      await tx.update(events).set({ conflict: true }).where(and(eq(events.runId, run.id), eq(events.n, event.n)));
      return 'conflict';
    }

    await tx.insert(jobs).values({
      runId: run.id, eventId: saved.id, kind: event.kind,
      serialKey: serialKey(event), // A kind such as `constructor` must not find JavaScript's own names.
      priority: Object.hasOwn(PRIORITY, event.kind) ? PRIORITY[event.kind] : 90,
    });
    await tx.execute(sql`select pg_notify('jobs', '')`);
    return 'saved';
  });
}
/** @typedef {ReturnType<typeof createEventStore>} SaveEvent */

/** @param {import('../db/drizzle.js').Db} tx @param {string} instance @param {string} cityRunId */
async function latestRun(tx, instance, cityRunId) {
  const [run] = await tx.select({ id: runs.id, status: runs.status, generation: runs.generation }).from(runs)
    .where(and(eq(runs.instance, instance), eq(runs.cityRunId, cityRunId)))
    .orderBy(desc(runs.generation)).limit(1);
  return run;
}

/** @param {import('../db/drizzle.js').Db} tx @param {string} instance @param {string} cityRunId @param {number} generation */
async function addRun(tx, instance, cityRunId, generation) {
  // Simultaneous first events agree on one row.
  await tx.insert(runs).values({ instance, cityRunId, generation }).onConflictDoNothing();
  // The City that knew the older run is gone. Never send its work to the new one.
  await tx.update(runs).set({ status: 'GONE' }).where(and(
    eq(runs.instance, instance), eq(runs.cityRunId, cityRunId), lt(runs.generation, generation),
    inArray(runs.status, ['JOINING', 'RUNNING']),
  ));
  const run = await latestRun(tx, instance, cityRunId);
  if (!run) throw new Error('RUN_NOT_SAVED');
  return run;
}

/**
 * @param {import('../db/drizzle.js').Db} tx @param {number} runId @param {number} n
 * @returns {Promise<{ fingerprint: string } | undefined>}
 */
async function savedEvent(tx, runId, n) {
  const [event] = await tx.select({ fingerprint: events.fingerprint }).from(events)
    .where(and(eq(events.runId, runId), eq(events.n, n)));
  return event;
}

/**
 * What an answer responds to. The event does not say it, but our own action does.
 * @param {import('../db/drizzle.js').Db} tx @param {number} runId
 * @param {import('../city/events.js').CityEvent} event
 */
async function askedFor(tx, runId, event) {
  if (event.kind !== 'ACTION_RESULT' || typeof event.action_id !== 'string') return undefined;
  const [action] = await tx.select({ request: actions.request }).from(actions)
    .where(and(eq(actions.runId, runId), eq(actions.cityActionId, event.action_id)));
  return action && String(/** @type {{ info?: string }} */ (action.request).info ?? 'NOTHING');
}
