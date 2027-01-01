import { and, eq, sql } from 'drizzle-orm';
import { CityError } from '../city/client.js';
import { orm } from '../db/drizzle.js';
import { runs } from '../db/schema.js';

/**
 * @typedef {{
 *   id: number, cityRunId: string, status: string, now: number, endsAt: number, secondsPerMinute: number
 * }} RunClock `now` and `endsAt` are City times in milliseconds
 */

/**
 * City time now. We ask the City every few seconds, because its clock can fall behind ours, and count
 * on from that answer. An event that came later can only show that more time has passed. Before the
 * first answer, all events count. The database clock is used throughout, so a restart or a second
 * process gives the same time. The clock stands still before the run starts.
 * @param {import('../db/drizzle.js').Db} db @param {number} runId @returns {Promise<RunClock | null>} null before the start
 */
export async function readClock(db, runId) {
  const { rows } = await db.execute(sql`
    select r.city_run_id, r.status, r.seconds_per_minute as spm, extract(epoch from r.ends_at) * 1000 as ends_at,
      1000 * (extract(epoch from now()) * 60 / r.seconds_per_minute + greatest(
        extract(epoch from r.clock_at) - extract(epoch from r.clock_seen_at) * 60 / r.seconds_per_minute,
        (select max(extract(epoch from e.city_at) - extract(epoch from e.received_at) * 60 / r.seconds_per_minute)
          from events e where e.run_id = r.id and e.kind <> 'BANK_JOINED'
            and (r.clock_seen_at is null or e.received_at > r.clock_seen_at)))) as now
    from runs r where r.id = ${runId}`);
  const row = /** @type {any} */ (rows[0]);
  if (!row?.spm || row.now === null) return null;
  const endsAt = Math.round(Number(row.ends_at));
  return {
    id: runId, cityRunId: row.city_run_id, status: row.status, endsAt, secondsPerMinute: row.spm,
    now: Math.min(Math.round(Number(row.now)), endsAt),
  };
}

/**
 * Compare our time with the City's for every run that is going.
 * @param {{ pool: import('pg').Pool, city: import('../city/client.js').CityClient, instance: string, log: import('../log.js').Log }} deps
 */
export function createClockSync({ pool, city, instance, log }) {
  const db = orm(pool);
  return async () => {
    const active = await db.select({ id: runs.id, cityRunId: runs.cityRunId }).from(runs).where(and(eq(runs.instance, instance), eq(runs.status, 'RUNNING')));
    await Promise.all(active.map(async ({ id, cityRunId }) => {
      try {
        const { at } = await city.readRun(cityRunId);
        await db.update(runs).set({ clockAt: new Date(at), clockSeenAt: sql`now()` }).where(eq(runs.id, id));
      } catch (error) {
        // The last answer still counts. The next try comes in a few seconds.
        log({ event: 'job_retry', code: error instanceof CityError ? error.code : 'DATABASE_ERROR' });
      }
    }));
  };
}

export const MINUTE = 60000;
/** Whole City minutes left until `at`. @param {RunClock} clock @param {number} at */
export const minutesUntil = (clock, at) => (at - clock.now) / MINUTE;
