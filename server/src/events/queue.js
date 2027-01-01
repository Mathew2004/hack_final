import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { orm } from '../db/drizzle.js';
import { jobs } from '../db/schema.js';

// Longer than one City call, short enough that a crash costs under two city minutes.
const LEASE_SECONDS = 15;
const MAX_BACKOFF_SECONDS = 30;

/** @typedef {{ id: number, runId: number, eventId: number | null, kind: string, attempts: number, leaseId: string }} Job */

/** @param {{ pool: import('pg').Pool, instance: string }} deps */
export function createQueue({ pool, instance }) {
  const db = orm(pool);
  /** Only the current lease holder may change a job. @param {Job} job */
  const held = (job) => and(eq(jobs.id, job.id), eq(jobs.leaseId, job.leaseId), eq(jobs.status, 'RUNNING'));

  return {
    /**
     * Take the most urgent job, including one whose worker died. A job waits while an older
     * unfinished job has the same serial key. Kinds without a handler stay in the queue.
     * Jobs from another City server are never taken, because its R-1 is not our R-1.
     * @param {string[]} kinds
     * @returns {Promise<Job | null>}
     */
    async claim(kinds) {
      const leaseId = randomUUID();
      const { rows } = await db.execute(sql`
        update jobs set status = 'RUNNING', lease_id = ${leaseId}, attempts = attempts + 1,
          leased_until = now() + make_interval(secs => ${LEASE_SECONDS})
        where id = (
          select j.id from jobs j join runs on runs.id = j.run_id
          where runs.instance = ${instance} and runs.status <> 'GONE' and j.kind in ${kinds}
            and ((j.status = 'READY' and j.run_at <= now())
              or (j.status = 'RUNNING' and j.leased_until < now()))
            and not exists (
              select 1 from jobs older
              where older.run_id = j.run_id and older.serial_key = j.serial_key
                and older.id < j.id and older.status in ('READY', 'RUNNING'))
          order by j.priority, j.id
          limit 1
          for update of j skip locked)
        returning id, run_id, event_id, kind, attempts`);
      const row = /** @type {any} */ (rows[0]);
      if (!row) return null;
      return {
        id: Number(row.id), runId: Number(row.run_id), kind: row.kind, attempts: row.attempts, leaseId,
        eventId: row.event_id === null ? null : Number(row.event_id),
      };
    },

    /** @param {Job} job */
    async done(job) {
      await db.update(jobs).set({ status: 'DONE', finishedAt: sql`now()`, leasedUntil: null, error: null })
        .where(held(job));
    },

    /** @param {Job} job @param {string} code */
    async fail(job, code) {
      await db.update(jobs).set({ status: 'FAILED', finishedAt: sql`now()`, leasedUntil: null, error: code })
        .where(held(job));
    },

    /** Try again later: 1 s, 2 s, 4 s, up to 30 s. @param {Job} job @param {string} code */
    async retry(job, code) {
      const seconds = Math.min(2 ** (job.attempts - 1), MAX_BACKOFF_SECONDS);
      await db.update(jobs).set({
        status: 'READY', leasedUntil: null, error: code,
        runAt: sql`now() + make_interval(secs => ${seconds})`,
      }).where(held(job));
    },
  };
}
/** @typedef {ReturnType<typeof createQueue>} Queue */
