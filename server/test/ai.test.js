import assert from 'node:assert/strict';
import test from 'node:test';
import { createAliaser, readAmount } from '../src/ai/alias.js';
import { readKind, readLanguage, readVictim } from '../src/ai/local.js';
import { createModelClient } from '../src/ai/openrouter.js';
import { answerQuestion, readText } from '../src/ai/read.js';
import { readRules } from '../src/ai/rules.js';

/** @param {(request: any) => unknown} reply */
function fakeModel(reply) {
  /** @type {any[]} */
  const sent = [];
  /** @type {any[]} */
  const costs = [];
  return {
    sent, costs, record: async (/** @type {any} */ usage) => void costs.push(usage),
    ask: async (/** @type {any} */ request) => {
      sent.push(request);
      const data = reply(request);
      return { data, usage: { task: request.task, model: request.model, ok: data !== null, tokensIn: 1, tokensOut: 1, cost: '0.0001', ms: 1 } };
    },
  };
}
const read = { kind: 'UNAUTHORIZED', lost: '[AMOUNT_1]', more_lost: [], transfer: null, own: null, other: null, victim: 'UNKNOWN', injection: false };

test('amounts in both scripts and every usual way of writing them', () => {
  for (const [text, value] of /** @type {const} */ ([
    ['85,000', 85000n], ['৮৫,০০০', 85000n], ['85 hajar', 85000n], ['৮৫ হাজার', 85000n], ['1.5 lakh', 150000n], ['2 lac', 200000n], ['20k', 20000n],
  ])) assert.equal(readAmount(text), value, text);
  assert.equal(readAmount('x'), null);
});

test('check 9: no phone, ID, amount, date or known name reaches the model', async () => {
  const model = fakeModel(() => read);
  const text = 'Ami Rahima Khatun, রহিমা। amar BC-1029 theke 85 hajar taka TX-7043816 diye gese, phone 01711-223344 / +8801811223344 / ০১৯১২৩৪৫৬৭৮, 01/01/2027 11:05 PM, a@b.com https://x.y/z [AMOUNT_9]';
  const reading = await readText({ text, names: ['Rahima Khatun', 'রহিমা'], ask: model.ask, record: model.record });
  const body = JSON.stringify(model.sent);
  for (const secret of ['Rahima', 'Khatun', 'রহিমা', '1029', '85', '7043816', '01711', '1811223344', '1912345678', '2027', '11:05', 'a@b.com', 'x.y']) {
    assert.equal(model.sent[0].user.includes(secret), false, secret);
    if (secret.length > 4) assert.equal(body.includes(secret), false, secret);
  }
  assert.deepEqual([reading.amounts[0], reading.transfers, reading.accounts], ['85000', ['TX-7043816'], ['BC-1029']]);
  assert.equal(model.costs.length, 1);
});

test('the second model answers when the first fails, is unclear or invents an alias', async () => {
  for (const bad of [null, { ...read, kind: 'UNCLEAR', lost: null }, { ...read, kind: 'OWN_MISTAKE' }, { ...read, kind: 'PURCHASE_DISPUTE' }, { ...read, kind: 'SPAM' }, { ...read, lost: '[AMOUNT_7]' }, { ...read, extra: 1 }]) {
    const model = fakeModel(({ model: name }) => (name.includes('haiku') ? bad : { ...read, kind: 'DECEIVED' }));
    const reading = await readText({ text: '5000 taka', names: [], ask: model.ask, record: model.record });
    assert.equal(reading.kind, 'DECEIVED');
    assert.equal(model.costs.length, 2);
  }
});

test('a theft is read once and fast, and the first reading stands when the second model is down', async () => {
  const quick = fakeModel(() => read);
  assert.equal((await readText({ text: '5000 taka', names: [], ask: quick.ask, record: quick.record })).kind, 'UNAUTHORIZED');
  assert.equal(quick.costs.length, 1);
  const alone = fakeModel(({ model: name }) => (name.includes('haiku') ? { ...read, kind: 'OWN_MISTAKE' } : null));
  assert.equal((await readText({ text: '5000 taka', names: [], ask: alone.ask, record: alone.record })).kind, 'OWN_MISTAKE');
});

test('a complaint about a freeze is never brushed off as a question', async () => {
  const model = fakeModel(() => ({ ...read, kind: 'QUESTION', lost: null }));
  assert.equal((await readText({ text: 'Amar account atke rakhsen keno?', names: [], ask: model.ask, record: model.record })).kind, 'UNFREEZE_REQUEST');
  assert.equal((await readText({ text: 'branch koyta porjonto khola?', names: [], ask: model.ask, record: model.record })).kind, 'QUESTION');
});

test('check 13: without a model, common phrases still work and doubt stays doubt', async () => {
  for (const [text, kind] of /** @type {const} */ ([
    ['আমি পাঠাইনি, টাকা চলে গেছে', 'UNAUTHORIZED'], ['ami pathai nai, taka kete nise', 'UNAUTHORIZED'],
    ['they said they were police, fake police', 'DECEIVED'], ['amar account freeze keno??', 'UNFREEZE_REQUEST'], ['Amar account atke rakhsen keno? charen', 'UNFREEZE_REQUEST'], ['wallet theke taka tulte parchi na', 'UNFREEZE_REQUEST'],
    ['vul number e taka chole gese', 'OWN_MISTAKE'], ['You won a lottery', 'SPAM'], ['onek dhonnobad apnader', 'THANKS'], ['dhonnobad, kintu abar taka chole gese, ami pathai nai', 'UNAUTHORIZED'], ["I wasn't tricked", 'UNCLEAR'], ['help', 'UNCLEAR'],
  ])) assert.equal(readKind(text), kind, text);
  assert.deepEqual(['আমার টাকা', 'amar taka nai', 'my 500 taka is gone'].map(readLanguage), ['bn', 'banglish', 'en']);
  assert.deepEqual(['My father was robbed', 'amar ammur account theke', 'আমার বাবার টাকা', 'it left my account', 'amar account theke', 'hello'].map(readVictim), ['OTHER', 'OTHER', 'OTHER', 'SELF', 'SELF', 'UNKNOWN']);
  const reading = await readText({ text: 'ami pathai nai 5,000', names: [], ask: null, record: async () => {} });
  assert.deepEqual([reading.by, reading.kind, reading.amounts], ['local', 'UNAUTHORIZED', ['5000']]);
});

test('requests to the model always refuse storage and training', async () => {
  /** @type {any} */
  let body;
  const ask = createModelClient({
    key: 'K', fetch: async (_url, options) => {
      body = JSON.parse(String(options?.body));
      return Response.json({ choices: [{ message: { content: '{"a":1}' } }], usage: { cost: 0.0002, prompt_tokens: 5 } });
    },
  });
  const { data, usage } = await ask({ task: 't', model: 'm', system: 's', user: 'u', schema: {}, timeoutMs: 1000 });
  assert.deepEqual(data, { a: 1 });
  assert.equal(usage.cost, '0.00020000');
  assert.equal(body.provider.zdr, true);
  assert.equal(body.provider.data_collection, 'deny');
  const down = await createModelClient({ key: 'K', fetch: async () => { throw new Error('PRIVATE'); } })(
    { task: 't', model: 'm', system: '', user: '', schema: {}, timeoutMs: 1000 });
  assert.equal(down.data, null);
});

test('an answer needs a real source, and its values come back from our side', async () => {
  const sources = [{ id: 'notice:1', title: 'Hours', date: '2026-12-30', text: 'On Thursday we close at 2:00 PM. Call 01700000000.' }];
  const good = fakeModel(() => ({ known: true, answer: 'We close at 2:00 PM. Call [PHONE_1].', sources: ['S1'] }));
  const input = { question: 'when?', names: [], sources, today: 'Friday 2027-01-01' };
  assert.deepEqual(await answerQuestion({ ...input, ...good }), { answer: 'We close at 2:00 PM. Call 01700000000.', sources: ['notice:1'] });
  assert.match(good.sent[0].user, /Friday 2027-01-01.*2026-12-30.*2:00 PM/u);
  assert.equal(good.sent[0].user.includes('01700000000'), false);
  for (const bad of [{ known: true, answer: 'x', sources: [] }, { known: true, answer: '[TIME_9]', sources: ['S1'] }, { known: true, answer: 'As S1 says, 2 PM.', sources: ['S1'] }, { known: false, answer: '', sources: [] }]) {
    assert.equal(await answerQuestion({ ...input, ...fakeModel(() => bad) }), null);
  }
  const aliaser = createAliaser();
  assert.throws(() => aliaser.show('[PHONE_1]'), /UNKNOWN_ALIAS/);
});

test('check 7b: a drafted rule counts only if the document says every word and number of it', async () => {
  const text = '# Circular 12\n\n1. One request may freeze up to **20,000 Tk**. For more, send separate requests.\n\n2. A temporary freeze lasts 15 minutes.\n\n3. Cite **DW-C12**.';
  const rule = {
    action: 'FREEZE', basis: 'DW-C12', minAmount: 1, maxAmount: 20000, proof: [], minutes: 15, nightFrom: null, nightTo: null, repeat: 'ADDS',
    clause: '1. One request may freeze up to 20,000 Tk. A temporary freeze lasts 15 minutes.',
  };
  /** @param {object} change */
  const run = async (change) => {
    const model = fakeModel(() => ({ rules: [{ ...rule, ...change }] }));
    return readRules({ document: { id: 'DW-C12', effective: '2027-01-01', text }, bank: 'DOEL', ask: model.ask, record: model.record });
  };
  const good = await run({});
  assert.deepEqual([good?.[0].maxAmount, good?.[0].minutes, good?.[0].proof, good?.[0].document], [20000, 15, ['TRACE'], 'DW-C12']);
  for (const bad of [
    { maxAmount: 200000 }, { minutes: 50 }, { basis: 'FC-02' }, { clause: 'The whole balance may be frozen. One request may freeze up to 20,000 Tk.' }, { proof: ['NOTHING'] }, { clause: '1. 2. 3.' },
  ]) assert.equal(await run(bad), null, JSON.stringify(bad));
  assert.equal(await readRules({ document: { id: 'X', effective: '2027-01-01', text }, bank: 'DOEL', ask: null, record: async () => {} }), null);
});
