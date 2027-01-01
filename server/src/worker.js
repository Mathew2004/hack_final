import { readConfig } from './config.js';
import { createPool, ping } from './db/pool.js';
import { createLogger } from './log.js';

const log = createLogger('worker');

// Preflight only. Do not simulate a running queue or consume real jobs.
async function checkDatabase() {
  const { databaseUrl } = readConfig();
  if (!databaseUrl) throw new Error('DATABASE_REQUIRED');
  const pool = createPool(databaseUrl, log);
  try {
    await ping(pool);
  } finally {
    await pool.end();
  }
}

try {
  await checkDatabase();
  log({ event: 'worker_db_ok' });
} catch {
  log({ event: 'worker_db_failed' });
  process.exitCode = 1;
}
