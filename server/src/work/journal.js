import { sql } from 'drizzle-orm';
import { llmCalls, steps } from '../db/schema.js';

/**
 * @typedef {{
 *   runId: number, caseId?: number | null, at: number, kind: string, title: string, result?: string, reason?: string,
 *   documents?: string[], evidence?: string[], doubts?: string[], banks?: string[], key?: string
 * }} Step `banks` may read it. With a `key`, the same step is written once for its case
 */

/**
 * Add to the audit journal, in the transaction of the change it describes.
 * @param {import('../db/drizzle.js').Db} tx @param {Step} step
 */
export async function record(tx, { at, ...step }) {
  await tx.insert(steps).values({ ...step, cityAt: new Date(at) }).onConflictDoNothing();
}

/**
 * Look at a case again, now or at a City time. An earlier look that is already planned is enough,
 * because every look plans the next one.
 * @param {import('../db/drizzle.js').Db} tx @param {{ id: number, runId: number }} theCase @param {number} [inSeconds]
 */
export async function wakeCase(tx, { id, runId }, inSeconds = 0) {
  await tx.execute(sql`
    insert into jobs (run_id, case_id, kind, serial_key, priority, run_at)
    select ${runId}, ${id}, 'LOOK', ${`case:${id}`}, 30, now() + make_interval(secs => ${Math.max(0, inSeconds)})
    where not exists (select 1 from jobs where case_id = ${id} and kind = 'LOOK' and status = 'READY'
      and run_at <= now() + make_interval(secs => ${Math.max(0, inSeconds)}))`);
  if (inSeconds <= 0) await tx.execute(sql`select pg_notify('jobs', '')`);
}

/**
 * @param {import('../db/drizzle.js').Db} db
 * @param {{ runId?: number, caseId?: number | null, messageId?: number | null, reportId?: number }} about
 * @returns {(usage: import('../ai/openrouter.js').Usage) => Promise<void>}
 */
export const recordUsage = (db, about) => async (usage) => {
  await db.insert(llmCalls).values({ ...about, ...usage });
};
