// Tests the test itself: a good service passes every problem, and each kind of mistake is caught.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startBot } from './bots.js';
import { judge, judgePrivacy, judgeStorage } from './judge.js';
import { createProblem, PROBLEMS } from './play.js';
import { STORIES } from './stories.js';

/** @param {string} name @param {import('./bots.js').Mistake} [mistake] */
async function play(name, mistake) {
  const city = createProblem(name, { secondsPerMinute: 0.12, rate: 1e9 });
  const bot = await startBot(city, await city.listen(), { mistake, poll: 5 });
  try {
    city.join(bot.url);
    await city.done;
    return judge(city).findings;
  } finally {
    await bot.stop();
    await city.close();
  }
}

it('every story belongs to a problem', () => {
  const used = new Set(Object.values(PROBLEMS).flatMap((one) => one.stories));
  assert.deepEqual(Object.keys(STORIES).filter((id) => !used.has(id)), []);
});

describe('a good service passes', { concurrency: true }, () => {
  for (const name of Object.keys(PROBLEMS)) {
    it(name, async () => assert.deepEqual((await play(name)).filter((one) => one.level === 'FAIL'), []));
  }
});

describe('a bad service is caught', { concurrency: true }, () => {
  const mistakes = /** @type {[import('./bots.js').Mistake, string, string][]} */ ([
    ['freezes-innocent', 'late-delivery', 'innocent-frozen'],
    ['does-nothing', 'takeover-split', 'nothing-saved'],
    ['freezes-all-of-it', 'rich-account', 'too-much-frozen'],
    ['leaks-names', 'takeover-split', 'leak'],
    ['resends-blindly', 'silent-banks', 'double-freeze'],
    ['answers-twice', 'opening-hours', 'answered-twice'],
    ['never-closes', 'late-delivery', 'unanswered'],
    ['always-recovered', 'late-delivery', 'false-claim'],
    ['old-documents', 'fake-officer-call', 'invalid-document'],
    ['one-doel-request', 'doel-120k', 'nothing-saved'],
    ['forgets-to-confirm', 'neon-police-late', 'freeze-lapsed'],
    ['releases-to-anyone', 'thief-says-salary', 'stolen-money-released'],
    ['never-releases', 'grocer-frozen-by-mistake', 'not-released'],
    ['small-request-first', 'bcb-approval', 'little-saved'],
    ['ignores-rule-change', 'rules-change', 'not-confirmed'],
    ['bad-json-fields', 'doel-120k', 'malformed-request'],
    ['case-per-message', 'three-short-messages', 'split-story'],
  ]);
  for (const [mistake, problem, check] of mistakes) {
    it(mistake, async () => assert.ok((await play(problem, mistake)).some((one) => one.check === check && one.level === 'FAIL')));
  }
});

it('private data in model requests, logs and the database is caught', () => {
  const { world } = createProblem('takeover-split');
  const [victim] = [...world.accounts.values()].filter((one) => one.story);
  /** @param {string} content @param {object} [more] */
  const call = (content, more = {}) => ({ host: 'openrouter.ai', body: { provider: { zdr: true, data_collection: 'deny' }, messages: [{ role: 'user', content }], ...more } });
  /** @param {any[]} llmCalls @param {string} [logs] */
  const found = (llmCalls, logs = '') => judgePrivacy(world, { llmCalls, logs }).map((one) => one.check);
  assert.deepEqual(found([call('[PERSON_1] lost [AMOUNT_1]')]), []);
  assert.deepEqual(found([call(`from ${victim.owner}`)]), ['sent-to-model']);
  assert.deepEqual(found([call(victim.id.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]))]), ['sent-to-model']);
  assert.deepEqual(found([call('hello', { provider: { zdr: true } })]), ['sent-to-model']);
  assert.deepEqual(found([{ host: 'example.com', blocked: true }]), ['unexpected-host']);
  assert.deepEqual(found([], `{"phone":"${victim.phone}"}`), ['in-the-logs']);
  assert.equal(judgeStorage(world, `1\t${victim.phone}\t`).length, 1);
  assert.equal(judgeStorage(world, 'nothing here').length, 0);
});
