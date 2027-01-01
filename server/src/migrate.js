import { readMigrationUrl } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { createLogger } from './log.js';

const log = createLogger('migrate');

try {
  const pool = createPool(readMigrationUrl(), log, { allowLocal: process.env.NODE_ENV !== 'production' });
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
  log({ event: 'migrated' });
} catch {
  log({ event: 'migration_failed' });
  process.exitCode = 1;
}
