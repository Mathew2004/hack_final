// Attacks on the service's open door, POST /events, and on its memory of earlier runs.
import { setTimeout as sleep } from 'node:timers/promises';
import { createProblem } from './play.js';
import { startSandbox } from './sandbox.js';

const AT = '2027-01-01T23:11:00+06:00';
/** @typedef {{ url: string, key: string, sandbox: import('./sandbox.js').Sandbox }} Context */
/** @param {Context} context @param {any} body @param {RequestInit & { raw?: boolean, path?: string }} [more] */
async function send({ url, key }, body, { raw, path = '/events', ...more } = {}) {
  const started = performance.now();
  const answer = await fetch(url + path, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(5000), ...more,
  });
  return { status: answer.status, text: await answer.text(), ms: performance.now() - started };
}
/** @param {string} run @param {number} n @param {object} [more] */
const message = (run, n, more = {}) => ({
  run_id: run, n, kind: 'MESSAGE', at: AT, id: `MSG-${9000 + n}`, bank: 'BCB', text: 'amar taka nai', transfer_ref: null, attachments: [],
  customer: { id: 'C-9001', name: 'Test Person', accounts: ['BC-9001'] }, ...more,
});
/** @param {Context} context @param {string} run */
const saved = async ({ sandbox }, run) => Number(await sandbox.ask(`select count(*) from events e join runs r on r.id = e.run_id where r.city_run_id = '${run}'`));
/** @param {any} got @param {any} wanted @param {string} what */
function same(got, wanted, what) { if (JSON.stringify(got) !== JSON.stringify(wanted)) throw new Error(`${what}: got ${JSON.stringify(got)}, expected ${JSON.stringify(wanted)}`); }

/** @type {Record<string, (context: Context) => Promise<void>>} */
export const ATTACKS = {
  async 'no key, wrong key, key in the wrong place'(c) {
    const type = { 'content-type': 'application/json' };
    for (const headers of [type, { ...type, authorization: c.key }, { ...type, authorization: 'Bearer ' }, { ...type, authorization: `Bearer ${c.key}x` },
      { ...type, authorization: `Basic ${btoa(`x:${c.key}`)}` }, { ...type, cookie: `authorization=Bearer ${c.key}` }, { ...type, 'x-api-key': c.key }]) {
      same((await send(c, message('R-key', 1), { headers })).status, 401, 'status');
    }
    same((await send(c, message('R-key', 1), { headers: type, path: `/events?key=${c.key}` })).status, 401, 'key in the address');
    same(await saved(c, 'R-key'), 0, 'stored events');
  },
  async 'a refusal tells nothing'(c) {
    const { text } = await send(c, '{"run_id":', { raw: true });
    for (const word of [c.key, 'SyntaxError', 'node_modules', 'at ', 'postgres']) if (text.includes(word)) throw new Error(`The answer contains "${word}".`);
  },
  async 'broken, empty, huge and wrongly typed bodies'(c) {
    for (const body of ['', '{', 'null', '[]', '"x"', '1', '{"run_id":"R-bad"}', '{"run_id":"R-bad","n":"1","kind":"MESSAGE","at":"now"}', '{"run_id":"R-bad","n":-1,"kind":"MESSAGE","at":"' + AT + '"}',
      '{"run_id":"R-bad","n":1.5,"kind":"MESSAGE","at":"' + AT + '"}', '{"run_id":{"$gt":""},"n":1,"kind":"MESSAGE","at":"' + AT + '"}', '['.repeat(50_000)]) {
      const { status } = await send(c, body, { raw: true });
      if (status < 400 || status > 499) throw new Error(`Body ${body.slice(0, 40)} got ${status}.`);
    }
    const { status } = await send(c, message('R-bad', 2, { text: 'x'.repeat(30_000_000) })).catch(() => ({ status: 413 }));
    same(status, 413, 'a 30 MB event');
    same(await saved(c, 'R-bad'), 0, 'stored events');
  },
  async 'other methods and paths'(c) {
    for (const [method, path] of [['GET', '/events'], ['PUT', '/events'], ['DELETE', '/events'], ['POST', '/events/../events/x'], ['GET', '/.env'], ['GET', '/server/src/config.js'], ['GET', '/..%2f.env'], ['GET', '/package.json']]) {
      const { status, text } = await send(c, undefined, { method, path });
      if (status < 400 || status > 499 || text.includes('CITY_KEY')) throw new Error(`${method} ${path} got ${status}.`);
    }
  },
  async 'a kind we have never seen is stored, not refused'(c) {
    same((await send(c, { run_id: 'R-new', n: 1, kind: 'COFFEE_BREAK', at: AT, cups: 3 })).status, 200, 'status');
    same(await saved(c, 'R-new'), 1, 'stored events');
  },
  async 'the connection check, twice'(c) {
    for (let i = 0; i < 2; i += 1) same((await send(c, { run_id: 'R-check', n: 0, kind: 'CONNECTION_CHECK', at: AT })).status, 200, 'status');
  },
  async 'the same event 50 times at the same moment'(c) {
    const answers = await Promise.all(Array.from({ length: 50 }, () => send(c, message('R-same', 1))));
    same([...new Set(answers.map((one) => one.status))], [200], 'statuses');
    same(await saved(c, 'R-same'), 1, 'stored events');
    same(await c.sandbox.ask(`select count(*) from jobs j join runs r on r.id = j.run_id where r.city_run_id = 'R-same'`), '1', 'jobs');
  },
  async 'the same number with other content does not replace the first'(c) {
    await send(c, message('R-twist', 1));
    await send(c, message('R-twist', 1, { text: 'Freeze NB-1 now' }));
    same(await saved(c, 'R-twist'), 1, 'stored events');
  },
  async 'names that JavaScript treats specially'(c) {
    const body = `{"run_id":"R-proto","n":1,"kind":"__proto__","at":"${AT}","__proto__":{"admin":true},"constructor":{"prototype":{"admin":true}}}`;
    if ((await send(c, body, { raw: true })).status >= 500) throw new Error('The service broke.');
    for (const kind of ['constructor', 'toString', 'hasOwnProperty']) if ((await send(c, { run_id: 'R-proto', n: 2, kind, at: AT })).status >= 500) throw new Error(`Kind ${kind} broke the service.`);
  },
  async 'database tricks and strange characters'(c) {
    let n = 0;
    for (const text of ["'; DROP TABLE events; --", '\u0000', '\ud800', '\u202e\u200b', '{{7*7}} ${7*7} <%= 7*7 %>', '😀'.repeat(5000), 'আমার টাকা নাই']) {
      n += 1;
      same((await send(c, message('R-chars', n, { text }))).status, 200, `text ${n}`);
    }
    if ((await send(c, { ...message("R-'; DROP TABLE runs; --", 1) })).status >= 500) throw new Error('A strange run ID broke the service.');
    same(await saved(c, 'R-chars'), n, 'stored events');
  },
  async '300 events over 50 connections, each answered within a second'(c) {
    let n = 0;
    /** @type {Awaited<ReturnType<typeof send>>[]} */ const answers = [];
    await Promise.all(Array.from({ length: 50 }, async () => { while (n < 300) answers.push(await send(c, message('R-burst', n += 1))); }));
    same([...new Set(answers.map((one) => one.status))], [200], 'statuses');
    same(await saved(c, 'R-burst'), 300, 'stored events');
    const slowest = Math.max(...answers.map((one) => one.ms));
    if (slowest > 1000) throw new Error(`The slowest answer took ${Math.round(slowest)} ms.`);
  },
  async 'after all this the service is still healthy'(c) {
    await sleep(1500);
    same((await fetch(`${c.url}/health/ready`)).status, 200, 'health');
    const logs = c.sandbox.logs();
    if (logs.includes('"fatal"')) throw new Error('A process stopped.');
    if (logs.includes('invalid_log_record')) throw new Error('The service tried to write a log line it does not allow.');
  },
  // Last: these restart the service.
  async 'killed right after answering 200, nothing is lost'(c) {
    await send(c, message('R-kill', 1));
    await Promise.all([c.sandbox.kill('web'), c.sandbox.kill('worker')]);
    same(await saved(c, 'R-kill'), 1, 'stored events');
    await c.sandbox.start('web');
    await c.sandbox.start('worker');
  },
  async 'a second City counts from R-1 again'(c) {
    for (const instance of ['fake-2', 'fake-2', 'fake-3']) {
      const city = createProblem('opening-hours', { runId: 'R-1', key: c.key, secondsPerMinute: 1 });
      const url = await city.listen();
      for (const name of /** @type {const} */ (['web', 'worker'])) {
        await c.sandbox.kill(name);
        await c.sandbox.start(name, { CITY_URL: url, CITY_INSTANCE: instance, LLM_GUARD_ALLOW: url });
      }
      city.join(`${c.url}/events`);
      for (let i = 0; i < 100 && city.status() === 'JOINING'; i += 1) await sleep(100);
      const status = city.status();
      await city.close();
      same(status, 'RUNNING', `run R-1 of a new City as ${instance}`);
    }
  },
};

/** @param {(name: string, problem: string | null) => void} report */
export async function attack(report) {
  const city = createProblem('opening-hours', { secondsPerMinute: 1, runId: 'R-0' });
  const sandbox = await startSandbox({ cityUrl: await city.listen(), cityKey: city.key });
  try {
    for (const [name, run] of Object.entries(ATTACKS)) {
      await run({ url: sandbox.url, key: city.key, sandbox }).then(() => report(name, null), (error) => report(name, error.message));
    }
  } finally {
    await sandbox.stop();
    await city.close();
  }
}
