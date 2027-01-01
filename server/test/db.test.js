import assert from 'node:assert/strict';
import test from 'node:test';
import { parseConfig } from '../src/config.js';
import { poolOptions } from '../src/db/pool.js';
import { transaction } from '../src/db/transaction.js';

const example = 'postgresql://golden_app:example@localhost:5432/golden_hour';
const tls = '?sslmode=verify-full&sslrootcert=ops/postgres/ca.crt';

test('config rejects invalid settings and excludes unrelated secrets', () => {
  assert.throws(() => parseConfig({ PORT: '65536' }), /INVALID_CONFIG/);
  assert.throws(() => parseConfig({ NODE_ENV: 'production' }), /DATABASE_REQUIRED/);
  assert.throws(() => parseConfig({ DATABASE_URL: 'https://localhost' }), /INVALID_CONFIG/);
  const config = parseConfig({ MIGRATION_DATABASE_URL: 'unused', OPENROUTER_API_KEY: 'unused' });
  assert.equal(JSON.stringify(config).includes('unused'), false);
});

test('pool requires the project CA and rejects TLS overrides', () => {
  const options = poolOptions(example + tls);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.match(options.ssl.ca, /BEGIN CERTIFICATE/);
  for (const suffix of ['', '?sslmode=disable', tls + '&ssl=false', tls + '&sslmode=require']) {
    assert.throws(() => poolOptions(example + suffix), /INVALID_DATABASE_CONFIG/);
  }
});

function fakePool(failRollback = false) {
  /** @type {string[]} */
  const calls = [];
  const client = {
    /** @param {string} sql */
    async query(sql) {
      calls.push(sql);
      if (failRollback && sql === 'ROLLBACK') throw new Error('disconnect');
    },
    /** @param {boolean} discard */
    release(discard) {
      calls.push(discard ? 'discard' : 'release');
    },
  };
  const pool = /** @type {import('pg').Pool} */ (/** @type {unknown} */ ({
    connect: async () => client,
  }));
  return { pool, calls };
}

test('transaction uses one connection through commit and releases it', async () => {
  const { pool, calls } = fakePool();
  const result = await transaction(pool, async (client) => {
    await client.query('SELECT 1');
    return 1;
  });
  assert.equal(result, 1);
  assert.deepEqual(calls, ['BEGIN', 'SELECT 1', 'COMMIT', 'release']);
});

test('rollback preserves the original error and discards a broken client', async () => {
  for (const broken of [false, true]) {
    const { pool, calls } = fakePool(broken);
    const error = new Error('work failed');
    await assert.rejects(transaction(pool, async () => { throw error; }), error);
    assert.deepEqual(calls, ['BEGIN', 'ROLLBACK', broken ? 'discard' : 'release']);
  }
});
