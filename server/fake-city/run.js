// Plays problems against the real service and prints what went wrong. See README.md.
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { attack } from './attacks.js';
import { startBot } from './bots.js';
import { judge, judgePrivacy, judgeStorage } from './judge.js';
import { createProblem, PROBLEMS } from './play.js';
import { startSandbox } from './sandbox.js';
import { STORIES } from './stories.js';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    speed: { type: 'string', default: '1' }, seed: { type: 'string', default: '1' }, llm: { type: 'string', default: 'pass' },
    restart: { type: 'boolean', default: false }, target: { type: 'string' }, port: { type: 'string', default: '4010' },
    key: { type: 'string', default: 'fake-city-key' }, bot: { type: 'string' }, json: { type: 'string' }, list: { type: 'boolean', default: false },
    together: { type: 'string', default: '4' }, logs: { type: 'boolean', default: false },
  },
});
const MIN = 60_000;
const secondsPerMinute = Number(options.speed);

if (options.list) {
  console.log('attacks\n  Attacks on POST /events and restarts.');
  for (const [name, problem] of Object.entries(PROBLEMS)) console.log(`${name}\n  ${problem.stories.join(', ')}`);
  console.log(`\nOr one story by name:\n  ${Object.keys(STORIES).join(', ')}`);
  process.exit(0);
}
const library = existsSync(new URL('./.library/documents.json', import.meta.url));
if (!library && !options.bot) {
  console.error('The bank documents are missing, so the service cannot learn any rule. Run fetch-library.js first (see README.md).');
  process.exit(2);
}
if (!options.bot && !Number.isInteger(secondsPerMinute)) {
  console.error('--speed must be a whole number of seconds: the City never sends fractions.');
  process.exit(2);
}

if (options.llm === 'pass' && !process.env.OPENROUTER_API_KEY && !options.target && !options.bot) console.error('OPENROUTER_API_KEY is not set, so every model request will fail. Use node --env-file=.env, or --llm off to test that on purpose.');

/** @param {string} name */
async function play(name) {
  const city = createProblem(name, { secondsPerMinute, seed: Number(options.seed), key: options.key, ...(options.bot ? { rate: 1e9 } : {}) });
  const url = await city.listen(options.target ? Number(options.port) : 0);
  /** @type {import('./sandbox.js').Sandbox | undefined} */ let sandbox;
  /** @type {{ stop(): Promise<void> } | undefined} */ let bot;
  /** @type {import('./judge.js').Finding[]} */ const extra = [];
  try {
    if (options.target) {
      console.log(`Start your service with CITY_URL=${url} CITY_KEY=${options.key} and a CITY_INSTANCE you have not used before.`);
      while (!await fetch(new URL('/health/ready', options.target)).then((answer) => answer.ok, () => false)) await sleep(500);
      city.join(options.target);
    } else if (options.bot) {
      const made = await startBot(city, url, { mistake: options.bot === 'good' ? undefined : /** @type {any} */ (options.bot) });
      bot = made;
      city.join(made.url);
    } else {
      sandbox = await startSandbox({ cityUrl: url, cityKey: options.key, llm: /** @type {any} */ (options.llm) });
      city.join(`${sandbox.url}/events`);
    }
    const started = Date.now();
    while (city.status() === 'JOINING' && Date.now() < started + 30_000) await sleep(100);
    if (city.status() !== 'JOINING') {
      if (options.restart && sandbox) {
        // Once while the first cases are open, once in the middle, without any warning.
        for (const minute of [7, 21, 33]) {
          const begin = city.end - 75 * MIN;
          while (city.now() < begin + minute * MIN) await sleep(50);
          await Promise.all([sandbox.kill('worker'), minute === 21 ? sandbox.kill('web') : undefined]);
          await sleep(300);
          if (minute === 21) await sandbox.start('web');
          await sandbox.start('worker');
        }
      }
      await city.done;
      await sleep(3000);
    }
    if (sandbox) {
      extra.push(...judgePrivacy(city.world, { llmCalls: sandbox.llmCalls(), logs: sandbox.logs() }), ...judgeStorage(city.world, await sandbox.dump()));
      const stored = Number(await sandbox.ask(`select count(distinct n) from events e join runs r on r.id = e.run_id where r.city_run_id = '${city.runId}'`));
      if (stored !== city.inbox.length) extra.push({ level: 'FAIL', check: 'lost-events', story: '-', text: `${city.inbox.length} events were sent and ${stored} were stored.` });
      const failed = await sandbox.ask("select kind || ' ' || coalesce(error, '') || ' x' || count(*) from jobs where status::text = 'FAILED' group by kind, error");
      if (failed) extra.push({ level: 'WARN', check: 'failed-jobs', story: '-', text: `Jobs that gave up: ${failed.replaceAll('\n', ', ')}.` });
      if (options.logs) console.log(sandbox.logs());
    }
    const { findings, rows } = judge(city);
    const calls = sandbox?.llmCalls().length ?? 0;
    return { name, findings: [...findings, ...extra], rows, calls };
  } finally {
    await sandbox?.stop();
    await bot?.stop();
    await city.close();
  }
}

/** @param {Awaited<ReturnType<typeof play>>} result */
function show({ name, findings, rows, calls }) {
  const fails = findings.filter((one) => one.level === 'FAIL').length;
  console.log(`\n${fails ? 'FAIL' : 'PASS'}  ${name}  (${fails} failures, ${findings.length - fails} warnings, ${calls} model requests)`);
  for (const row of rows) {
    const bad = findings.filter((one) => one.story === row.id);
    const money = row.loss ? `saved ${row.frozen.toLocaleString('en-US')} of ${row.loss.toLocaleString('en-US')}${row.firstFreeze === null ? '' : `, first freeze after ${row.firstFreeze} min`}` : '';
    console.log(`  ${bad.some((one) => one.level === 'FAIL') ? 'x' : bad.length ? '!' : '-'} ${row.id.padEnd(26)} ${row.cases.padEnd(30)} ${money}`);
    for (const one of bad) console.log(`      ${one.level} ${one.check}: ${one.text}`);
  }
  for (const one of findings.filter((finding) => finding.story === '-')) console.log(`  ${one.level} ${one.check}: ${one.text}`);
}

const wanted = positionals.length ? positionals : ['easy'];
const queue = [...new Set(wanted.flatMap((one) => one === 'all' ? ['attacks', ...Object.keys(PROBLEMS)] : [one]))];
for (const name of queue) {
  if (name !== 'attacks' && !PROBLEMS[name] && !STORIES[name]) { console.error(`There is no problem or story called "${name}". Try --list.`); process.exit(2); }
}
let failures = 0;
/** @type {any[]} */ const results = [];
await Promise.all(Array.from({ length: options.target ? 1 : Number(options.together) }, async () => {
  for (let name = queue.shift(); name; name = queue.shift()) {
    if (name === 'attacks') {
      /** @type {string[]} */ const lines = [];
      await attack((what, problem) => { lines.push(`  ${problem ? 'x' : '-'} ${what}${problem ? `\n      FAIL ${problem}` : ''}`); if (problem) failures += 1; });
      console.log(`\nattacks\n${lines.join('\n')}`);
      results.push({ name, lines });
    } else {
      const result = await play(name);
      failures += result.findings.filter((one) => one.level === 'FAIL').length;
      results.push(result);
      show(result);
    }
  }
}));
if (options.json) writeFileSync(options.json, JSON.stringify(results, null, 2));
console.log(`\n${failures ? `${failures} failures` : 'No failures'} in ${results.length} problem${results.length === 1 ? '' : 's'}.`);
process.exit(failures ? 1 : 0);
