import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createCityClient } from '../src/city/client.js';
import { withoutSecrets } from '../src/city/events.js';
import { createLimiter } from '../src/city/limiter.js';
import { parseConfig } from '../src/config.js';
import { fingerprint, open, seal } from '../src/crypto.js';
import { event } from './helpers/events.js';

/** @param {() => Response | Promise<Response>} answer */
const client = (answer) => createCityClient({
  url: 'http://city.test', key: 'KEY', fetch: async () => answer(),
});

test('City errors keep the fixed code and never the message', async () => {
  const cases = /** @type {const} */ ([
    [() => Response.json({ error: 'TOKEN_INVALID', message: 'PRIVATE' }, { status: 403 }), 'TOKEN_INVALID'],
    [() => Response.json({ error: 'call 01700000000' }, { status: 400 }), 'BAD_ANSWER'],
    [() => new Response('<html>', { status: 502 }), 'BAD_ANSWER'],
    [() => Response.json({ bank: 'BCB', connected: false }), 'BAD_ANSWER'],
    [() => { throw new Error('PRIVATE'); }, 'NO_ANSWER'],
  ]);
  for (const [answer, code] of cases) {
    await assert.rejects(client(answer).connectBank('R-1', 'BCB', 't'), { name: 'CityError', code, message: code });
  }
});

test('"slow down" is tried again, because it did not happen', async () => {
  let calls = 0;
  const city = client(() => ((calls += 1) < 3 ? Response.json({ error: 'SLOW_DOWN' }, { status: 429 }) : Response.json({ bank: 'BCB', connected: true })));
  assert.equal((await city.connectBank('R-1', 'BCB', 't')).connected, true);
  assert.equal(calls, 3);
});

test('requests carry the key and cannot escape their path', async () => {
  /** @type {any[]} */
  const calls = [];
  const city = createCityClient({
    url: 'http://city.test', key: 'KEY',
    fetch: async (...args) => {
      calls.push(args);
      return Response.json({ bank: 'BCB', connected: true });
    },
  });
  await city.connectBank('R-1/../x', 'BCB', 'secret');
  const [url, options] = calls[0];
  assert.equal(url, 'http://city.test/v1/runs/R-1%2F..%2Fx/banks/BCB/connect');
  assert.equal(options.headers.Authorization, 'Bearer KEY');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(JSON.parse(options.body), { token: 'secret' });
});

test('the limiter holds the rate and lets urgent calls pass', async () => {
  const wait = createLimiter({ limit: 2, windowMs: 60 });
  const start = performance.now();
  /** @type {[string, number][]} */
  const order = [];
  await Promise.all(/** @type {const} */ ([['a', 5], ['b', 5], ['late', 9], ['urgent', 0], ['normal', 5]])
    .map(async ([name, priority]) => {
      await wait(priority);
      order.push([name, performance.now() - start]);
    }));
  assert.deepEqual(order.map(([name]) => name), ['a', 'b', 'urgent', 'normal', 'late']);
  assert.ok(order[2][1] >= 58 && order[4][1] >= 116);
});

test('codes and phones are removed, other answers are kept', () => {
  const result = (/** @type {object} */ value) =>
    withoutSecrets(event(1, { kind: 'ACTION_RESULT', action_id: 'A-1', result: value })).result;
  assert.deepEqual(result({ phone: '01700000000', code: '004821' }), { phone: '[removed]', code: '[removed]' });
  for (const text of ['004821', '০০৪৮২১', ' 48-21. ']) {
    assert.deepEqual(result({ status: 'AVAILABLE', text }), { status: 'AVAILABLE', text: '[removed]' });
  }
  for (const text of ['TX-7043816', '85000 taka at 11 PM', 'na']) {
    assert.deepEqual(result({ status: 'AVAILABLE', text }), { status: 'AVAILABLE', text });
  }
  const update = (/** @type {string} */ info) =>
    withoutSecrets(event(2, { kind: 'CALLER_UPDATE', info, text: 'code 004821' })).text;
  assert.equal(update('ONE_TIME_CODE'), '[removed]');
  assert.equal(update('HOW_IT_HAPPENED'), 'code 004821');
});

test('stored payloads are encrypted, and fingerprints ignore key order only', () => {
  const key = randomBytes(32);
  const sealed = seal(key, { text: 'আমি পাঠাইনি' });
  assert.deepEqual(open(key, sealed), { text: 'আমি পাঠাইনি' });
  sealed[sealed.length - 1] ^= 1;
  assert.throws(() => open(key, sealed));
  assert.equal(fingerprint(key, { a: 1, b: [{ c: 2, d: null }] }), fingerprint(key, { b: [{ d: null, c: 2 }], a: 1 }));
  assert.notEqual(fingerprint(key, { a: [1, 2] }), fingerprint(key, { a: [2, 1] }));
});

test('City settings are all or nothing', () => {
  const full = {
    CITY_URL: 'http://localhost:12027/', CITY_KEY: 'k', CITY_INSTANCE: 'runner-1',
    DATA_KEY: randomBytes(32).toString('base64'),
  };
  assert.equal(parseConfig({}).city, undefined);
  assert.equal(parseConfig(full).city?.url, 'http://localhost:12027');
  assert.throws(() => parseConfig({ ...full, CITY_KEY: undefined }), /INVALID_CITY_CONFIG/);
  assert.throws(() => parseConfig({ ...full, DATA_KEY: 'c2hvcnQ=' }), /INVALID_CITY_CONFIG/);
});
