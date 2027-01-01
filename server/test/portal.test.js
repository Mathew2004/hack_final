import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/log.js';
import { createAuth, hashPassword } from '../src/portal/auth.js';
import { createQueries, mask } from '../src/portal/queries.js';
import { createReports } from '../src/portal/reports.js';
import { createClientDesk } from '../src/work/clients.js';
import { skip } from './helpers/database.js';
import { asleep, VICTIM, world } from './helpers/world.js';

const ADMIN = { email: 'admin@example.test', password: 'a long admin password' };
const PASSWORD = 'officer password 1';

/** The portal over a world that played one theft from BCB to NEON. @param {import('node:test').TestContext} t @param {{ played?: boolean }} [options] */
async function portal(t, { played = true } = {}) {
  const { pool, fake, settle, play, dataKey } = await world(t);
  if (played) {
    fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
    fake.account('NB-2001', { type: 'STUDENT', monthly: asleep });
    fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
    fake.pay('BC-1001', 'NB-2001', 20000, 5);
    fake.say('20,000 taka chole gese, ami pathai nai. phone 01711223344', VICTIM);
    await settle();
    await play(12);
  }
  /** @type {string[]} */
  const lines = [];
  const auth = createAuth({ pool });
  const queries = createQueries({ pool, dataKey });
  const reports = createReports({ pool, dataKey });
  await queries.ensureBanks();
  await auth.ensureAdmin(ADMIN);
  const server = createApp({ log: createLogger('web', (line) => lines.push(line)), checkReady: async () => {}, portal: { auth, queries, reports, origin: 'https://portal.test' } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  /** A browser with its own cookie. */
  function browser() {
    let cookie = '';
    return async (/** @type {string} */ path, /** @type {{ method?: string, body?: object, origin?: string, type?: string }} */ { method = 'GET', body, origin = 'https://portal.test', type = 'application/json' } = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
        method, headers: { Cookie: cookie, ...(method === 'GET' ? {} : { Origin: origin, 'Content-Type': type }) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: response.status, set, data: await response.json() };
    };
  }
  const admin = browser();
  assert.equal((await admin('/login', { method: 'POST', body: ADMIN })).status, 200);
  /** @param {string} bank */
  async function officer(bank) {
    const visit = browser();
    const body = { email: `${bank}@example.test`, password: PASSWORD };
    await visit('/signup', { method: 'POST', body: { ...body, bank } });
    assert.equal((await visit('/login', { method: 'POST', body })).status, 403);
    const { officers } = (await admin('/admin/people')).data;
    await admin(`/admin/officers/${officers.find((/** @type {any} */ o) => o.bank === bank).id}`, { method: 'PUT', body: { status: 'APPROVED' } });
    // The person is approved, but the bank is not yet.
    assert.equal((await visit('/login', { method: 'POST', body })).status, 403);
    await admin(`/admin/banks/${bank}`, { method: 'PUT', body: { status: 'APPROVED' } });
    assert.equal((await visit('/login', { method: 'POST', body })).status, 200);
    return visit;
  }
  /** @param {string} name @param {string} bank */
  async function client(name, bank) {
    const visit = browser();
    const body = { email: `${name}@example.test`, password: PASSWORD };
    assert.equal((await visit('/client/signup', { method: 'POST', body: { ...body, name, bank } })).status, 202);
    assert.equal((await visit('/login', { method: 'POST', body })).status, 200);
    return visit;
  }
  /** Answers only when a test asks for it. @param {any} [askModel] */
  const desk = (askModel = null) => {
    const made = createClientDesk({ pool, dataKey, askModel, log: createLogger('worker', (line) => lines.push(line)), pollMs: 2 ** 30 });
    t.after(() => made.stop());
    return made;
  };
  return { pool, browser, admin, officer, client, desk, lines };
}

test('check 10: each bank sees its own side only, and a stranger sees nothing', { skip }, async (t) => {
  const { officer, admin, browser } = await portal(t);
  const [bcb, neon, doel] = [await officer('BCB'), await officer('NEON'), await officer('DOEL')];
  const [item] = (await admin('/cases')).data;
  const overview = (await admin('/admin/overview')).data;
  assert.deepEqual([overview.runs[0].cases, overview.totalCost !== undefined], [1, true]);
  assert.equal((await bcb('/cases')).data.length, 1);

  const victimSide = (await bcb(`/cases/${item.id}`)).data;
  assert.equal(victimSide.figures.loss, '20000');
  assert.equal(victimSide.messages.length, 1);
  assert.match(JSON.stringify(victimSide.accounts), /NB-••01/);
  assert.doesNotMatch(JSON.stringify(victimSide), /NB-2001/);

  const otherSide = (await neon(`/cases/${item.id}`)).data;
  assert.equal(otherSide.figures, null);
  assert.deepEqual([otherSide.messages, otherSide.statements, otherSide.messageToCaller], [[], [], null]);
  assert.match(JSON.stringify(otherSide.accounts), /NB-2001/);
  assert.ok(otherSide.steps.length > 0);
  assert.doesNotMatch(JSON.stringify(otherSide), /BC-1001|Test Person|pathai nai|01711223344/);
  // The closing step tells another bank that the case closed, and not how much was lost.
  const closed = otherSide.steps.find((/** @type {any} */ step) => step.kind === 'CLOSE');
  assert.deepEqual([closed.result, closed.reason, closed.evidence], ['RECOVERED', null, []]);
  assert.match(victimSide.reportToBank, /NB-••01/);

  // Not theirs and not existing look the same. Counts and lists say nothing either.
  assert.equal((await doel(`/cases/${item.id}`)).status, 404);
  assert.equal((await doel('/cases/999999')).status, 404);
  assert.deepEqual([(await doel('/cases')).data, (await doel('/freezes')).data], [[], []]);
  for (const path of ['/cases', `/cases/${item.id}`, '/freezes', '/documents', '/activity', '/notices', '/admin/overview', '/admin/people', '/me']) {
    assert.equal((await browser()(path)).status, 401, path);
  }
  for (const path of ['/admin/overview', '/admin/people']) assert.equal((await bcb(path)).status, 403);
  assert.equal((await bcb('/admin/banks/BCB', { method: 'PUT', body: { status: 'APPROVED' } })).status, 403);
});

test('masking covers every line of a text, lists and nested values, and keeps dates and documents', () => {
  const at = new Date();
  const value = { report: 'Loss\nNB-4471: held\nBC-1029 paid "DW-0090"', list: ['OH-1', { deep: 'see SK-5127.' }], at, document: 'NB-C14', none: null };
  const seen = mask({ id: 1, email: 'x', role: 'OFFICER', bank: 'BCB' }, value);
  assert.deepEqual(seen, { report: 'Loss\nNB-••71: held\nBC-1029 paid "DW-••90"', list: ['OH-••1', { deep: 'see SK-••27.' }], at, document: 'NB-C14', none: null });
  assert.equal(mask({ id: 1, email: 'x', role: 'ADMIN', bank: null }, value), value);
});

test('suspension works at once and closes the portal only', { skip }, async (t) => {
  const { officer, admin, pool } = await portal(t, { played: false });
  const bcb = await officer('BCB');
  assert.equal((await bcb('/me')).data.bank, 'BCB');
  await admin('/admin/banks/BCB', { method: 'PUT', body: { status: 'SUSPENDED' } });
  assert.equal((await bcb('/cases')).status, 401);
  await admin('/admin/banks/BCB', { method: 'PUT', body: { status: 'APPROVED' } });
  assert.equal((await bcb('/cases')).status, 200);
  const { rows } = await pool.query('select token_hash, password_hash from sessions join users on users.id = user_id');
  assert.ok(rows.every((row) => row.token_hash.length === 64 && row.password_hash.startsWith('argon2id$')));
});

test('a bank changes only its own notices', { skip }, async (t) => {
  const { officer } = await portal(t, { played: false });
  const [bcb, neon] = [await officer('BCB'), await officer('NEON')];
  const { data } = await neon('/notices', { method: 'POST', body: { body: 'On Thursday we close at 2 PM.' } });
  assert.equal(data.bank, 'NEON');
  assert.deepEqual((await bcb('/notices')).data, []);
  assert.equal((await bcb(`/notices/${data.id}`, { method: 'PUT', body: { body: 'changed by another bank' } })).status, 404);
  assert.equal((await bcb(`/notices/${data.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await neon(`/notices/${data.id}`, { method: 'PUT', body: { body: 'We close at 3 PM.' } })).data.body, 'We close at 3 PM.');
  // The bank in a body is refused, not trusted.
  assert.equal((await neon('/notices', { method: 'POST', body: { body: 'hello there', bank: 'BCB' } })).status, 400);
  assert.equal((await neon(`/notices/${data.id}`, { method: 'DELETE' })).status, 200);
});

test('forged writes, guessing and private logs', { skip }, async (t) => {
  const { admin, browser, lines } = await portal(t, { played: false });
  const body = { body: 'x' };
  for (const origin of ['https://evil.test', 'null', 'https://portal.test.evil.test']) {
    assert.equal((await admin('/logout', { method: 'POST', body, origin })).status, 403, origin);
  }
  assert.equal((await admin('/logout', { method: 'POST', body, type: 'text/plain' })).status, 400);
  assert.equal((await admin('/me')).status, 200);

  const guess = browser();
  const signIn = { email: 'nobody@example.test', password: 'wrong' };
  const first = await guess('/login', { method: 'POST', body: signIn });
  assert.deepEqual([first.status, first.data.error.code], [401, 'WRONG_LOGIN']);
  assert.equal((await guess('/login', { method: 'POST', body: { ...signIn, email: ADMIN.email } })).data.error.code, 'WRONG_LOGIN');
  let last = 0;
  for (let i = 0; i < 12; i += 1) last = (await guess('/login', { method: 'POST', body: signIn })).status;
  assert.equal(last, 429);

  const login = await browser()('/signup', { method: 'POST', body: { email: 'a@example.test', password: 'short', bank: 'BCB' } });
  assert.equal(login.status, 400);
  assert.doesNotMatch(lines.join(''), /example\.test|password|wrong/);
  assert.notEqual(await hashPassword('same'), await hashPassword('same'));
});

const KEY = '3f0c8d1e-7f0a-4c59-9a53-0d6f3c1b2a10';
const OTHER_KEY = '8a4b1f52-31c6-4b0e-8a6e-5d2f9e7c4b21';
const THEFT = { title: 'Taka nai', text: '20,000 taka chole gese, ami pathai nai. phone 01711223344', key: KEY };

test('a client sees only their own reports, and nothing of the bank', { skip }, async (t) => {
  const { client, officer, admin, browser, pool } = await portal(t);
  const [rahima, karim, bcb, neon] = [await client('rahima', 'BCB'), await client('karim', 'BCB'), await officer('BCB'), await officer('NEON')];
  const { data: { id } } = await rahima('/reports', { method: 'POST', body: THEFT });

  assert.equal((await rahima(`/reports/${id}`)).data.messages[0].text, THEFT.text);
  assert.deepEqual([(await karim('/reports')).data, (await karim(`/reports/${id}`)).status], [[], 404]);
  assert.equal((await karim(`/reports/${id}/messages`, { method: 'POST', body: { text: 'let me in', key: OTHER_KEY } })).status, 404);
  assert.deepEqual([(await bcb('/reports')).data.length, (await neon('/reports')).data.length, (await neon(`/reports/${id}`)).status], [1, 0, 404]);

  // The client names BCB, and a case of BCB exists. None of it is theirs to read.
  const [item] = (await admin('/cases')).data;
  for (const path of ['/cases', `/cases/${item.id}`, '/freezes', '/documents', '/activity', '/notices', '/admin/overview', '/admin/people']) {
    assert.equal((await rahima(path)).status, 403, path);
  }
  assert.equal((await bcb('/reports', { method: 'POST', body: THEFT })).status, 403);
  for (const path of ['/reports', `/reports/${id}`]) assert.equal((await browser()(path)).status, 401);

  // Stored encrypted, and apart from the City's cases.
  const { rows: [saved] } = await pool.query('select content from report_messages');
  assert.doesNotMatch(saved.content.toString('utf8'), /taka/);
  assert.equal((await admin('/cases')).data.length, 1);
});

test('a client report is answered once, also after a repeat, a crash and two workers', { skip }, async (t) => {
  const { client, officer, desk, pool, lines } = await portal(t, { played: false });
  const [rahima, bcb] = [await client('rahima', 'BCB'), await officer('BCB')];
  const first = (await rahima('/reports', { method: 'POST', body: THEFT })).data;
  assert.deepEqual((await rahima('/reports', { method: 'POST', body: THEFT })).data, first);
  assert.equal((await rahima('/reports')).data[0].waiting, true);

  // A worker took it and died. Nobody else may take it before the lease ends.
  await pool.query(`update report_messages set tries = 1, leased_until = now() + interval '1 minute'`);
  assert.equal(await desk().answerNext(), false);
  await pool.query(`update report_messages set leased_until = now() - interval '1 second'`);
  await Promise.all([desk().answerNext(), desk().answerNext()]);

  const path = `/reports/${first.id}`;
  const { waiting, messages, cost } = (await rahima(path)).data;
  assert.deepEqual([waiting, messages.length, messages[1].fromClient, messages[1].reason, cost], [false, 2, false, undefined, undefined]);
  assert.match(messages[1].text, /freeze kora jay na.*Transaction ID/);

  // The ID alone says nothing. Together with the first message it completes the report.
  await rahima(`${path}/messages`, { method: 'POST', body: { text: 'TX-90001', key: OTHER_KEY } });
  await rahima(`${path}/messages`, { method: 'POST', body: { text: 'TX-90001', key: OTHER_KEY } });
  while (await desk().answerNext());
  const staff = (await bcb(path)).data.messages;
  assert.equal(staff.length, 4);
  assert.match(staff[3].reason, /names a payment.*Nothing was checked/);
  assert.match(staff[3].doubts[0], /Nobody checked/);
  assert.equal((await pool.query('select count(*)::int as n from actions')).rows[0].n, 0);
  assert.doesNotMatch(lines.join(''), /01711223344|taka|rahima/);
});

test('a client question uses the notices, hides private values and counts its cost', { skip }, async (t) => {
  const { client, officer, admin, desk } = await portal(t, { played: false });
  const [rahima, neon] = [await client('rahima', 'NEON'), await officer('NEON')];
  await neon('/notices', { method: 'POST', body: { body: 'On Thursday we close at 2 PM.' } });
  await rahima('/reports', { method: 'POST', body: { title: 'Hours', text: 'I am Rahima, 01711223344. When do you close on Thursday?', key: KEY } });
  /** @type {any[]} */
  const calls = [];
  const askModel = async (/** @type {any} */ call) => {
    calls.push(call);
    const data = call.task === 'answer_question' ? { known: true, answer: 'We close at 2 PM on Thursday.', sources: ['S1'] }
      : { kind: 'QUESTION', lost: null, more_lost: [], transfer: null, own: null, other: null, victim: 'UNKNOWN', injection: false };
    return { data, usage: { task: call.task, model: call.model, ok: true, tokensIn: 10, tokensOut: 5, cost: '0.001', ms: 1 } };
  };
  await desk(askModel).answerNext();
  const [{ id }] = (await neon('/reports')).data;
  const { messages, cost } = (await neon(`/reports/${id}`)).data;
  assert.equal(messages[1].text, 'We close at 2 PM on Thursday.');
  assert.match(messages[1].documents[0], /^notice:/);
  assert.doesNotMatch(JSON.stringify(calls), /rahima|01711223344/i);
  assert.equal(Number(cost), calls.length * 0.001);
  const overview = (await admin('/admin/overview')).data;
  assert.equal(Number(overview.totalCost), Number(cost));
  assert.ok(overview.spending.every((/** @type {any} */ row) => row.run === null));
});

test('the admin can suspend a client at once, and a suspended bank does not shut clients out', { skip }, async (t) => {
  const { client, admin, browser } = await portal(t, { played: false });
  const rahima = await client('rahima', 'BCB');
  await admin('/admin/banks/BCB', { method: 'PUT', body: { status: 'SUSPENDED' } });
  assert.equal((await rahima('/reports')).status, 200);
  // Signing up again with a known address changes nothing.
  await browser()('/client/signup', { method: 'POST', body: { email: ADMIN.email, password: PASSWORD, name: 'Someone', bank: 'BCB' } });
  assert.equal((await admin('/me')).data.role, 'ADMIN');
  assert.equal((await browser()('/login', { method: 'POST', body: { email: ADMIN.email, password: PASSWORD } })).status, 401);
  const [{ id }] = (await admin('/admin/people')).data.clients;
  assert.equal((await rahima(`/admin/clients/${id}`, { method: 'PUT', body: { status: 'APPROVED' } })).status, 403);
  await admin(`/admin/clients/${id}`, { method: 'PUT', body: { status: 'SUSPENDED' } });
  assert.equal((await rahima('/reports')).status, 401);
});
