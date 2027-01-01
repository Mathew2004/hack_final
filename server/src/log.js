import { z } from 'zod';

// Closed vocabularies keep URLs, error text, identifiers and request objects out of logs.
const lifecycle = z.strictObject({
  event: z.enum(['listening', 'stopping', 'stopped', 'worker_db_ok', 'worker_started', 'migrated']),
});
const failure = z.strictObject({
  event: z.enum(['startup_failed', 'pool_error', 'fatal', 'shutdown_failed', 'worker_db_failed', 'migration_failed', 'queue_error', 'event_conflict', 'library_failed', 'report_failed']),
});
// Codes are fixed words from the City or from us. Digits are refused, so no ID or phone fits.
const work = z.strictObject({
  event: z.enum(['job_retry', 'job_failed', 'replay_failed']),
  code: z.string().regex(/^[A-Z][A-Z_]{0,39}$/),
});
export const method = z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER']);
const access = z.strictObject({
  event: z.enum(['http_completed', 'http_aborted']),
  requestId: z.uuidv4(),
  method,
  route: z.enum(['live', 'ready', 'events', 'index', 'asset', 'session', 'signup', 'admin', 'cases', 'bank', 'reports', 'unmatched']),
  status: z.int().min(100).max(599).nullable(),
  durationMs: z.number().nonnegative(),
});

const recordSchema = z.union([lifecycle, failure, work, access]);
/** @typedef {import('zod').infer<typeof recordSchema>} LogRecord */
/** @typedef {(record: LogRecord) => void} Log */

/** @param {LogRecord} record */
function severity(record) {
  if ('code' in record) return record.event === 'job_retry' ? 'warn' : 'error';
  if (!('status' in record)) return failure.safeParse(record).success ? 'error' : 'info';
  if (record.status === null || record.status >= 400 && record.status < 500) return 'warn';
  return record.status >= 500 ? 'error' : 'info';
}

/**
 * @param {'web'|'worker'|'migrate'} service
 * @param {(line: string) => void} write
 * @returns {Log}
 */
export function createLogger(service, write = (line) => process.stdout.write(line)) {
  return (input) => {
    const parsed = recordSchema.safeParse(input);
    const entry = parsed.success
      ? { level: severity(parsed.data), ...parsed.data }
      : { level: 'error', event: 'invalid_log_record' };
    write(JSON.stringify({ time: new Date().toISOString(), service, ...entry }) + '\n');
  };
}
