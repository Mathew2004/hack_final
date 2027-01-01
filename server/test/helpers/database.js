import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { runMigrations } from '../../src/db/migrate.js';

const url = process.env.TEST_DATABASE_URL;

/** Database tests run only when TEST_DATABASE_URL names a disposable server. */
export const skip = url ? false : 'TEST_DATABASE_URL is not set';

/**
 * A fresh migrated database, dropped after the test.
 * @param {import('node:test').TestContext} t
 */
export async function testDatabase(t) {
  const name = 'gh_test_' + randomBytes(6).toString('hex');
  const admin = new Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const own = new URL(String(url));
  own.pathname = '/' + name;
  const pool = new Pool({ connectionString: own.href, max: 10 });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  });
  await runMigrations(pool);
  return pool;
}
