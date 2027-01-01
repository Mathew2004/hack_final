import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const caPath = fileURLToPath(new URL('../../../ops/postgres/ca.crt', import.meta.url));

/**
 * Build explicit options so URL parameters cannot override TLS or load other files.
 * @param {string} databaseUrl
 * @param {string} [trustedCaPath]
 */
export function poolOptions(databaseUrl, trustedCaPath = caPath) {
  const url = new URL(databaseUrl);
  const params = url.searchParams;
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname || !url.username || !url.password || url.pathname.length < 2 ||
    params.size !== 2 || params.get('sslmode') !== 'verify-full' ||
    params.get('sslrootcert') !== 'ops/postgres/ca.crt'
  ) {
    throw new Error('INVALID_DATABASE_CONFIG');
  }

  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: { ca: readFileSync(trustedCaPath, 'utf8'), rejectUnauthorized: true },
    max: 5,
    connectionTimeoutMillis: 2000,
    idleTimeoutMillis: 10000,
    statement_timeout: 5000,
    query_timeout: 6000,
    idle_in_transaction_session_timeout: 10000,
  };
}

/**
 * @param {string} databaseUrl
 * @param {import('../log.js').Log} log
 */
export function createPool(databaseUrl, log) {
  const pool = new Pool(poolOptions(databaseUrl));
  pool.on('error', () => log({ event: 'pool_error' }));
  return pool;
}

/** @param {Pool} pool */
export async function ping(pool) {
  await pool.query('SELECT 1');
}
