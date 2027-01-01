import { eq } from 'drizzle-orm';
import { open } from '../crypto.js';
import { orm } from '../db/drizzle.js';
import { events, runs } from '../db/schema.js';

/** The job can never succeed, so do not try again. */
export class PermanentError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.name = 'PermanentError';
    this.code = code;
  }
}

/** Decrypt the event behind a job and check its shape. @param {{ pool: import('pg').Pool, dataKey: Buffer }} deps */
export function createLoader({ pool, dataKey }) {
  const db = orm(pool);
  /**
   * @template T
   * @param {import('./queue.js').Job} job
   * @param {import('zod').ZodType<T>} schema
   */
  return async function load(job, schema) {
    const [row] = await db.select({ payload: events.payload, cityRunId: runs.cityRunId, cityAt: events.cityAt })
      .from(events).innerJoin(runs, eq(runs.id, events.runId)).where(eq(events.id, Number(job.eventId)));
    const parsed = schema.safeParse(open(dataKey, row.payload));
    if (!parsed.success) throw new PermanentError('UNEXPECTED_SHAPE');
    return { event: parsed.data, cityRunId: row.cityRunId, at: row.cityAt.getTime() };
  };
}
