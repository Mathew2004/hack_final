import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/log.js';

/**
 * @param {import('node:test').TestContext} t
 * @param {() => Promise<void>} checkReady
 */
async function fixture(t, checkReady = async () => {}) {
  /** @type {string[]} */
  const lines = [];
  const log = createLogger('web', (line) => lines.push(line));
  const server = createApp({ log, checkReady }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  const address = server.address();
  assert(address && typeof address === 'object');
  return { base: 'http://127.0.0.1:' + address.port, lines };
}

test('liveness, readiness and response security headers', async (t) => {
  const { base } = await fixture(t);
  const live = await fetch(base + '/health/live');
  assert.equal(live.status, 200);
  assert.equal(live.headers.get('cache-control'), 'no-store');
  assert.equal(live.headers.get('x-powered-by'), null);
  assert.match(live.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.equal((await fetch(base + '/health/ready')).status, 200);
});

test('database failure is private and does not affect liveness', async (t) => {
  const { base, lines } = await fixture(t, async () => {
    throw new Error('SENSITIVE_DATABASE_DETAIL');
  });
  const ready = await fetch(base + '/health/ready');
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), {
    error: { code: 'SERVICE_UNAVAILABLE', requestId: ready.headers.get('x-request-id') },
  });
  assert.equal((await fetch(base + '/health/live')).status, 200);
  assert.doesNotMatch(lines.join(''), /SENSITIVE_DATABASE_DETAIL/);
});

test('no event acknowledgments, redirects or browser fallback for API requests', async (t) => {
  const { base } = await fixture(t);
  for (const [path, status] of /** @type {const} */ ([
    ['/events', 503], ['/events/', 404], ['/EVENTS', 404], ['/api/private', 404],
  ])) {
    const response = await fetch(base + path, { method: 'POST', redirect: 'error' });
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  }
});

test('exactly one private log per request with a fresh server-generated ID', async (t) => {
  const { base, lines } = await fixture(t);
  const headers = {
    'X-Request-Id': 'FORGED_ID',
    Authorization: 'Bearer PRIVATE_TOKEN',
    Cookie: 'sid=PRIVATE_COOKIE',
    'Content-Type': 'application/json',
  };
  const ids = new Set();
  for (const path of ['/events?phone=01700000000', '/private/01700000000']) {
    const response = await fetch(base + path, {
      method: 'POST', headers, body: JSON.stringify({ text: '০১৭০০০০০০০০' }),
    });
    const requestId = response.headers.get('x-request-id');
    assert.match(requestId ?? '', /^[0-9a-f-]{36}$/);
    ids.add(requestId);
  }
  assert.equal(ids.size, 2);
  assert.equal(lines.length, 2);
  assert.doesNotMatch(lines.join(''), /PRIVATE|FORGED|01700000000|০১৭০০০০০০০০|phone|private/);
  const records = lines.map((line) => JSON.parse(line));
  assert.deepEqual(records.map((r) => r.route), ['events', 'unmatched']);
  for (const record of records) {
    assert.equal(record.event, 'http_completed');
    assert.ok(ids.delete(record.requestId));
    assert.ok(record.durationMs >= 0);
  }
});

test('an invalid log payload is discarded in full', () => {
  let output = '';
  const log = createLogger('worker', (line) => { output = line; });
  const invalid = /** @type {const} */ ({ event: 'pool_error', message: 'PRIVATE' });
  log(invalid);
  assert.equal(JSON.parse(output).event, 'invalid_log_record');
  assert.doesNotMatch(output, /PRIVATE/);
});
