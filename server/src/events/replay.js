import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { CityError } from '../city/client.js';
import { orm } from '../db/drizzle.js';
import { events, runs } from '../db/schema.js';

/**
 * Ask the City for events we missed and save them through the same path as new ones.
 * @param {{
 *   pool: import('pg').Pool, instance: string, city: import('../city/client.js').CityClient,
 *   saveEvent: import('./store.js').SaveEvent, log: import('../log.js').Log
 * }} deps
 */
export function createReplay({ pool, instance, city, saveEvent, log }) {
  const db = orm(pool);

  /** @param {{ id: number, cityRunId: string }} run */
  async function replayRun(run) {
    // The last number before the first gap. Events count up from 1.
    const { rows } = await db.execute(sql`
      select coalesce(max(n), 0) as last from (
        select n, row_number() over (order by n) as position from ${events}
        where ${events.runId} = ${run.id} and n > 0) saved
      where n = position`);
    for (const event of await city.readInbox(run.cityRunId, Number(rows[0].last))) {
      if (event.run_id !== run.cityRunId) throw new CityError('BAD_ANSWER');
      if (await saveEvent(event) === 'conflict') log({ event: 'event_conflict' });
    }
  }

  return async () => {
    // An ended run stays on the list until the events before RUN_ENDED are all here.
    const incomplete = sql`(select max(n) > count(*) from ${events} where ${events.runId} = ${runs.id} and n > 0)`;
    const active = await db.select({ id: runs.id, cityRunId: runs.cityRunId }).from(runs).where(and(
      eq(runs.instance, instance),
      or(inArray(runs.status, ['JOINING', 'RUNNING']), and(eq(runs.status, 'ENDED'), incomplete)),
    ));
    await Promise.all(active.map(async (run) => {
      try {
        await replayRun(run);
      } catch (error) {
        const code = error instanceof CityError ? error.code : 'INTERNAL_ERROR';
        log({ event: 'replay_failed', code });
        if (code === 'RUN_NOT_FOUND') await db.update(runs).set({ status: 'GONE' }).where(eq(runs.id, run.id));
      }
    }));
  };
}
