import { z } from 'zod';

// Closed vocabularies keep URLs, error text, identifiers and request objects out of logs.
const lifecycle = z.strictObject({
  event: z.enum(['listening', 'stopping', 'stopped', 'worker_db_ok']),
});
const failure = z.strictObject({
  event: z.enum(['startup_failed', 'pool_error', 'fatal', 'shutdown_failed', 'worker_db_failed']),
});
export const method = z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER']);
const access = z.strictObject({
  event: z.enum(['http_completed', 'http_aborted']),
  requestId: z.uuidv4(),
  method,
  route: z.enum(['live', 'ready', 'events', 'index', 'asset', 'unmatched']),
  status: z.int().min(100).max(599).nullable(),
  durationMs: z.number().nonnegative(),
});

const recordSchema = z.union([lifecycle, failure, access]);
/** @typedef {import('zod').infer<typeof recordSchema>} LogRecord */
/** @typedef {(record: LogRecord) => void} Log */

/** @param {LogRecord} record */
function severity(record) {
  if (!('status' in record)) return failure.safeParse(record).success ? 'error' : 'info';
  if (record.status === null || record.status >= 400 && record.status < 500) return 'warn';
  return record.status >= 500 ? 'error' : 'info';
}

/**
 * @param {'web'|'worker'} service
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
