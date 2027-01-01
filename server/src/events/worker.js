import { CityError } from '../city/client.js';
import { PermanentError } from './load.js';

const RENEW_MS = 5000;

/**
 * Claim jobs until stopped. A notification wakes the loop and a poll catches a missed one.
 * @param {{
 *   queue: import('./queue.js').Queue,
 *   handlers: Record<string, (job: import('./queue.js').Job) => Promise<void>>,
 *   log: import('../log.js').Log, concurrency?: number, pollMs?: number, maxAttempts?: number
 * }} options
 */
export function startWorker({ queue, handlers, log, concurrency = 10, pollMs = 1000, maxAttempts = 100 }) {
  const kinds = Object.keys(handlers);
  /** @type {Set<Promise<void>>} */
  const running = new Set();
  let stopping = false;
  let claiming = false;
  let again = false;

  /** @param {import('./queue.js').Job} job */
  async function work(job) {
    // A job that reads a file or waits for a model can take longer than one lease.
    const renewal = setInterval(() => void queue.renew(job).catch(() => log({ event: 'queue_error' })), RENEW_MS);
    try {
      try {
        await handlers[job.kind](job);
      } catch (error) {
        const known = error instanceof CityError || error instanceof PermanentError;
        const code = known ? error.code : 'INTERNAL_ERROR';
        const final = error instanceof PermanentError || job.attempts >= maxAttempts;
        log({ event: final ? 'job_failed' : 'job_retry', code });
        await (final ? queue.fail(job, code) : queue.retry(job, code));
        return;
      }
      await queue.done(job);
    } catch {
      // The result could not be saved. The lease expires and the job runs again.
      log({ event: 'job_retry', code: 'DATABASE_ERROR' });
    } finally {
      clearInterval(renewal);
    }
  }

  async function wake() {
    if (claiming) {
      again = true;
      return;
    }
    claiming = true;
    try {
      do {
        again = false;
        while (!stopping && running.size < concurrency) {
          const job = await queue.claim(kinds);
          if (!job) break;
          const task = work(job).finally(() => {
            running.delete(task);
            void wake();
          });
          running.add(task);
        }
      } while (again && !stopping && running.size < concurrency);
    } catch {
      log({ event: 'queue_error' });
    } finally {
      claiming = false;
    }
  }

  const timer = setInterval(wake, pollMs);
  void wake();
  return {
    wake,
    /** Take no new jobs and let the current ones finish. */
    async stop() {
      stopping = true;
      clearInterval(timer);
      await Promise.allSettled(running);
    },
  };
}
