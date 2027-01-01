import { and, eq, inArray } from 'drizzle-orm';
import { bankJoined, runStarted } from '../city/events.js';
import { CityError } from '../city/client.js';
import { open } from '../crypto.js';
import { orm } from '../db/drizzle.js';
import { bankConnections, events, runs } from '../db/schema.js';

/** The job can never succeed, so do not try again. */
export class PermanentError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.name = 'PermanentError';
    this.code = code;
  }
}

const CONNECT_REFUSED = ['TOKEN_INVALID', 'RUN_NOT_FOUND', 'BANK_NOT_FOUND', 'RUN_FINISHED'];

/**
 * One function for each kind of job. Each is safe to run twice.
 * @param {{ pool: import('pg').Pool, city: import('../city/client.js').CityClient, dataKey: Buffer }} deps
 * @returns {Record<string, (job: import('./queue.js').Job) => Promise<void>>}
 */
export function createHandlers({ pool, city, dataKey }) {
  const db = orm(pool);

  /**
   * @template T
   * @param {import('./queue.js').Job} job
   * @param {import('zod').ZodType<T>} schema
   */
  async function load(job, schema) {
    const [row] = await db.select({ payload: events.payload, cityRunId: runs.cityRunId })
      .from(events).innerJoin(runs, eq(runs.id, events.runId)).where(eq(events.id, Number(job.eventId)));
    const parsed = schema.safeParse(open(dataKey, row.payload));
    if (!parsed.success) throw new PermanentError('UNEXPECTED_SHAPE');
    return { event: parsed.data, cityRunId: row.cityRunId };
  }

  return {
    async BANK_JOINED(job) {
      const { event, cityRunId } = await load(job, bankJoined);
      const connection = and(eq(bankConnections.runId, job.runId), eq(bankConnections.bank, event.bank));
      await db.insert(bankConnections).values({ runId: job.runId, bank: event.bank }).onConflictDoNothing();
      const [{ status }] = await db.select({ status: bankConnections.status }).from(bankConnections).where(connection);
      if (status === 'CONNECTED') return;
      try {
        await city.connectBank(cityRunId, event.bank, event.token);
      } catch (error) {
        if (!(error instanceof CityError) || !CONNECT_REFUSED.includes(error.code)) throw error;
        await db.update(bankConnections).set({ status: 'FAILED' }).where(connection);
        throw new PermanentError(error.code);
      }
      await db.update(bankConnections).set({ status: 'CONNECTED', connectedAt: new Date() }).where(connection);
    },

    async RUN_STARTED(job) {
      const { event } = await load(job, runStarted);
      const run = eq(runs.id, job.runId);
      await db.update(runs).set({
        startsAt: new Date(event.starts_at), endsAt: new Date(event.ends_at),
        secondsPerMinute: event.seconds_per_minute,
      }).where(run);
      // Events can arrive out of order. A run never goes back from ENDED.
      await db.update(runs).set({ status: 'RUNNING' }).where(and(run, eq(runs.status, 'JOINING')));
    },

    async RUN_ENDED(job) {
      await db.update(runs).set({ status: 'ENDED' })
        .where(and(eq(runs.id, job.runId), inArray(runs.status, ['JOINING', 'RUNNING'])));
    },
  };
}
