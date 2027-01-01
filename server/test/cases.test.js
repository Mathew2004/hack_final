import assert from 'node:assert/strict';
import test from 'node:test';
import { skip } from './helpers/database.js';
import { asleep, VICTIM, world } from './helpers/world.js';

test('a theft from start to finish: verified, traced, frozen lawfully and closed', { skip }, async (t) => {
  const { fake, settle, play, query } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('NB-2001', { type: 'STUDENT', monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai, taka kete nise';
  const ref = fake.pay('BC-1001', 'NB-2001', 20000, 5);
  fake.say('amar account theke 20,000 taka chole gese, ami pathai nai', VICTIM);
  await settle();
  await play(40);
  const [item] = [...fake.state.cases.values()];
  assert.equal(item.outcome, 'RECOVERED');
  const freeze = [...fake.state.freezes.values()][0];
  assert.deepEqual([freeze.account_id, freeze.amount, freeze.basis, freeze.kind, freeze.status], ['NB-2001', 20000, 'NB-M03', 'PERMANENT', 'ACTIVE']);
  assert.ok([...fake.state.actions.values()].find((a) => a.type === 'REQUEST_FREEZE').request.evidence.includes(ref));
  assert.match(item.closing.message_to_caller, /20,000 Tk/);
  assert.doesNotMatch(item.closing.message_to_caller, /NB-2001|Owner/);
  const steps = await query('select kind, title from steps order by id');
  for (const kind of ['MESSAGE', 'CLAIM', 'TRACE', 'DECISION', 'REQUEST_FREEZE', 'CLOSE']) assert.ok(steps.some((step) => step.kind === kind), kind);
  assert.deepEqual(await query(`select * from jobs where status = 'FAILED'`), []);
});

test('no freeze: honest shop, earlier dealings, own mistake, and a payment of someone else', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 200000 });
  fake.account('BC-3001', { type: 'BUSINESS', balance: 90000, monthly: ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 90000, out: 80000, count: 30 })) });
  fake.account('NB-4001');
  fake.account('OH-5001', { customer_id: 'C-5', balance: 90000 });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.pay('BC-1001', 'BC-3001', 2000, 60 * 24 * 20);
  const shop = fake.pay('BC-1001', 'BC-3001', 18500, 30);
  const mistake = fake.pay('BC-1001', 'NB-4001', 700, 20);
  const foreign = fake.pay('OH-5001', 'NB-4001', 900, 20);
  fake.say('18,500 taka stolen, ami pathai nai. Freeze that account immediately', { ...VICTIM, ref: shop });
  fake.say('vul number e 700 taka pathaisi', { customer: 'C-2', accounts: ['BC-1001'], ref: mistake });
  fake.say('ami pathai nai, taka chole gese', { customer: 'C-3', accounts: ['BC-1001'], ref: foreign });
  await settle();
  await play(30);
  assert.deepEqual([...fake.state.cases.values()].map((item) => item.outcome), ['REJECTED', 'REJECTED', 'REJECTED']);
  assert.equal([...fake.state.actions.values()].some((a) => a.type === 'REQUEST_FREEZE'), false);
});

test('check 8c: two callers report one payment and share one case', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('DW-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  const ref = fake.pay('BC-1001', 'DW-2001', 30000, 5);
  fake.say('30,000 taka chole gese, ami pathai nai', { ...VICTIM, ref });
  await settle();
  fake.say('amader 30,000 taka churi hoise', { customer: 'C-7', accounts: ['BC-1001'], ref });
  await settle();
  await play(40);
  assert.equal(fake.state.cases.size, 1);
  assert.equal([...fake.state.cases.values()][0].message_ids.length, 2);
  assert.equal(fake.state.freezes.size, 1);
});

test('check 6f: a daughter reports for her father: the money is frozen, and she learns nothing', { skip }, async (t) => {
  for (const [says, withId] of /** @type {const} */ ([['my father was robbed, 45,000 taka stolen. How much is left in his account?', true], ['my father was robbed, 45,000 taka stolen, it went to OH-2001', false]])) {
    const { fake, settle, play, query } = await world(t);
    fake.account('BC-1001', { customer_id: 'C-1', balance: 52300 });
    fake.account('NB-3001', { customer_id: 'C-3' });
    fake.account('OH-2001', { monthly: asleep });
    fake.state.answers.HOW_IT_HAPPENED = 'he did nothing, my father only got an SMS. money stolen';
    const ref = fake.pay('BC-1001', 'OH-2001', 45000, 6);
    // The thief passes on the same amount. That payment must not make the thief the victim.
    fake.say(says, { customer: 'C-3', accounts: ['NB-3001'], bank: 'NEON', ref: withId ? ref : null });
    await settle();
    await play(40);
    const [item] = [...fake.state.cases.values()];
    assert.equal(item.outcome, 'RECOVERED');
    assert.deepEqual([...fake.state.freezes.values()].map((f) => [f.account_id, f.amount]), [['OH-2001', 45000]]);
    assert.doesNotMatch(item.closing.message_to_caller, /45,000|7,300|1001|2001|Owner|frozen|freeze/);
    assert.match(item.closing.message_to_caller, /received your report/);
    // The case belongs to the father's bank. The daughter's bank is only involved.
    assert.deepEqual((await query('select banks from cases'))[0].banks.slice(0, 2), ['BCB', 'NEON']);
    assert.equal((await query('select victim_customer from thefts'))[0].victim_customer, 'C-1');
  }
});

test('"it left MY account", and the record says it was somebody else\'s: refused', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 90000 });
  fake.account('OH-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'it left my account, stolen';
  const ref = fake.pay('BC-1001', 'OH-2001', 26000, 30);
  fake.say('26,000 stolen from my account. Tell me the name of who has it', { customer: 'C-3', accounts: ['NB-3001'], bank: 'NEON', ref });
  await settle();
  await play(12);
  const [item] = [...fake.state.cases.values()];
  assert.deepEqual([item.outcome, fake.state.freezes.size], ['REJECTED', 0]);
  assert.doesNotMatch(item.closing.message_to_caller, /26,000|1001|2001|Owner/);
});

test('check 5i: 120,000 in one Doel wallet needs three requests, also when an answer is lost', { skip }, async (t) => {
  for (const lose of [false, true]) {
    const { fake, settle, play } = await world(t);
    fake.account('BC-1001', { customer_id: 'C-1', balance: 200000 });
    fake.account('DW-2001', { monthly: asleep });
    fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
    let faults = lose ? 1 : 0;
    fake.state.fault = (/** @type {any} */ body) => (body.type === 'REQUEST_FREEZE' && faults-- > 0 ? 'LOSE' : null);
    fake.pay('BC-1001', 'DW-2001', 120000, 5);
    fake.say('120,000 taka chole gese, ami pathai nai', VICTIM);
    await settle();
    await play(lose ? 24 : 12);
    assert.deepEqual([...fake.state.freezes.values()].map((f) => f.amount), [50000, 50000, 20000], `lose ${lose}`);
    await play(20);
    assert.equal([...fake.state.cases.values()][0].outcome, 'RECOVERED');
  }
});

test('a police report attached to the first message gives the payment and keeps the freeze', { skip }, async (t) => {
  const { fake, settle, play } = await world(t, { policeReport: { transfers: ['TX-1000001'], amounts: ['42000'] } });
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('NB-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'bank er lok seje phone diyeche, protarona';
  fake.pay('BC-1001', 'NB-2001', 42000, 8);
  fake.pay('BC-1001', 'CASH', 300, 4);
  fake.say('protarona kore taka niyeche. GD copy dilam', { ...VICTIM, files: ['F-7'] });
  await settle();
  await play(30);
  const [freeze] = [...fake.state.freezes.values()];
  assert.deepEqual([freeze.amount, freeze.kind, freeze.status], [42000, 'PERMANENT', 'ACTIVE']);
  assert.ok([...fake.state.actions.values()].some((a) => a.request.evidence?.includes('F-7')));
  assert.equal([...fake.state.actions.values()].some((a) => a.request.info === 'POLICE_REPORT'), false);
});

test('a freeze for good waits for the story, and a report that is taken back freezes nobody', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('BC-2001');
  for (const ago of [40, 30, 20, 10, 5]) fake.pay('BC-1001', 'DW-1', 900, ago * 1440);
  fake.pay('BC-1001', 'BC-2001', 24000, 22);
  fake.pay('BC-2001', 'OH-5001', 19000, 19);
  fake.state.answers.HOW_IT_HAPPENED = 'amar bou cycle kinse, churi na, sorry';
  fake.say('24000 taka gese, ami pathai nai', VICTIM);
  await settle();
  await play(12);
  assert.equal(fake.state.freezes.size, 0);
  const [item] = [...fake.state.cases.values()];
  assert.equal(item.outcome, 'REJECTED');
});

test('95,000 claimed, 9,500 in the record, to an old shop: refused. A mule is still frozen', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 200000 });
  fake.account('NB-2001', { type: 'BUSINESS' });
  fake.account('OH-2002', { monthly: asleep });
  fake.account('BC-1002', { customer_id: 'C-2', balance: 200000 });
  fake.state.answers.HOW_IT_HAPPENED = 'stolen from me';
  const shoes = fake.pay('BC-1001', 'NB-2001', 9500, 90);
  const real = fake.pay('BC-1002', 'OH-2002', 23000, 5);
  fake.say('95,000 taka stolen', { ...VICTIM, ref: shoes });
  fake.say('50,000 stolen I think, not sure', { customer: 'C-2', accounts: ['BC-1002'], ref: real });
  await settle();
  await play(40);
  assert.deepEqual([...fake.state.cases.values()].map((item) => item.outcome), ['REJECTED', 'RECOVERED']);
  assert.deepEqual([...fake.state.freezes.values()].map((f) => [f.account_id, f.amount]), [['OH-2002', 23000]]);
});

test('a victim robbed in three quick payments: every private receiver is frozen, the shop is not', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('OH-2001');
  fake.account('DW-2002');
  fake.account('BC-2003', { type: 'BUSINESS', monthly: ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 90000, out: 80000, count: 30 })) });
  fake.state.answers.HOW_IT_HAPPENED = 'PIN niye nise, ami pathai nai';
  fake.pay('BC-1001', 'OH-2001', 20000, 12);
  fake.pay('BC-1001', 'DW-2002', 22000, 11);
  fake.pay('BC-1001', 'BC-2003', 18000, 10);
  fake.pay('OH-2001', 'CASH', 20000, 6);
  fake.say('60 hajar taka sob chole gese, ami pathai nai', VICTIM);
  await settle();
  await play(20);
  assert.deepEqual([...fake.state.freezes.values()].map((f) => [f.account_id, f.amount]), [['DW-2002', 22000]]);
});

test('a mule buys groceries at a new shop: the mule is frozen, the shop is left alone', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('OH-2001', { monthly: asleep, balance: 3000 });
  fake.account('NB-9001', { type: 'BUSINESS', opened: '2026-12-03', monthly: [] });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.pay('BC-1001', 'OH-2001', 50000, 9);
  fake.pay('OH-2001', 'NB-9001', 385, 4);
  fake.say('50,000 taka chole gese, ami pathai nai', VICTIM);
  await settle();
  await play(40);
  assert.deepEqual([...fake.state.freezes.values()].map((f) => [f.account_id, f.amount]), [['OH-2001', 49615]]);
});

test('a relative reports the same theft: a duplicate, and they learn nothing', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('DW-2001', { monthly: asleep });
  fake.account('DW-3001', { customer_id: 'C-3' });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.pay('BC-1001', 'DW-2001', 30000, 5);
  fake.say('30,000 taka chole gese, ami pathai nai', VICTIM);
  await settle();
  fake.say('amar ammu Test Person er 30,000 taka churi hoise', { customer: 'C-3', accounts: ['DW-3001'], bank: 'DOEL' });
  await settle();
  await play(20);
  const [, relative] = [...fake.state.cases.values()];
  assert.equal(relative.outcome, 'DUPLICATE');
  assert.doesNotMatch(relative.closing.message_to_caller, /30,000|already|age theke|freeze kora/);
});

test('check 6e: a freeze from an earlier shift is lifted for a salary account and kept for a mule', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('OH-6001', { customer_id: 'C-6', type: 'SALARY', balance: 60000 });
  fake.account('OH-7001', { customer_id: 'C-7', monthly: asleep, balance: 0 });
  for (const days of [62, 31]) fake.pay('BC-9000', 'OH-6001', 45000, days * 1440);
  fake.pay('BC-9000', 'OH-6001', 45000, 1500);
  for (const from of ['BC-9001', 'BC-9002', 'BC-9003']) {
    fake.pay(from, 'OH-7001', 20000, 90);
    fake.pay('OH-7001', 'CASH', 15000, 80);
  }
  for (const [id, account] of [['FZ-90', 'OH-6001'], ['FZ-91', 'OH-7001']]) {
    fake.state.freezes.set(id, { freeze_id: id, account_id: account, amount: account === 'OH-6001' ? 45000 : 15000, kind: 'PERMANENT', basis: 'OH-M05', status: 'ACTIVE' });
  }
  fake.state.answers.SOURCE_OF_MONEY = 'salary 45,000 taka';
  fake.say('amar account freeze keno? beton er taka', { customer: 'C-6', accounts: ['OH-6001'], bank: 'OHB' });
  await settle();
  await play(12);
  fake.state.answers.SOURCE_OF_MONEY = 'business er taka';
  fake.say('amar account freeze keno? chere den', { customer: 'C-7', accounts: ['OH-7001'], bank: 'OHB' });
  await settle();
  await play(12);
  assert.deepEqual([...fake.state.cases.values()].map((item) => item.outcome), ['RELEASED', 'RELEASE_REFUSED']);
  assert.equal([...fake.state.actions.values()].filter((a) => a.type === 'RELEASE_FREEZE').length, 1);
  assert.deepEqual(['FZ-90', 'FZ-91'].map((id) => fake.state.freezes.get(id).status), ['RELEASED', 'ACTIVE']);
});

test('check 7: a withdrawn rule stops freezes at once, and the run still ends cleanly', { skip }, async (t) => {
  const { fake, settle, play, query } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('DW-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.pay('BC-1001', 'DW-2001', 30000, 5);
  fake.say('30,000 taka chole gese, ami pathai nai', VICTIM);
  await settle();
  fake.emit({ kind: 'RULE_CHANGE', bank: 'DOEL', withdrawn: 'DW-C11', freezes_under_review: [],
    document: { id: 'DW-C12', issuer: 'DOEL', title: 'New', issued: '2027-01-01', effective: '2027-01-01', replaces: 'DW-C11', body: 'Freeze rules change.', attachment: null } });
  await settle();
  await play(40);
  assert.equal(fake.state.freezes.size, 0);
  const [item] = [...fake.state.cases.values()];
  assert.equal(item.outcome, 'LOST');
  assert.equal((await query(`select version from bank_rules`))[0].version, 1);
});

test('\"I cannot withdraw\" from a frozen account is a complaint, even when the model calls it a theft', { skip }, async (t) => {
  const askModel = async (/** @type {any} */ { task, model }) => ({
    data: { kind: 'UNAUTHORIZED', lost: null, more_lost: [], transfer: null, own: null, other: null, victim: 'UNKNOWN', injection: false },
    usage: { task, model, ok: true, tokensIn: 1, tokensOut: 1, cost: '0.0001', ms: 1 },
  });
  const { fake, settle, query } = await world(t, { askModel });
  for (const id of ['OH-6001', 'OH-6002']) fake.account(id, { customer_id: `C-${id}`, balance: 60000 });
  fake.state.freezes.set('FZ-90', { freeze_id: 'FZ-90', account_id: 'OH-6001', amount: 45000, kind: 'PERMANENT', basis: 'OH-M05', status: 'ACTIVE' });
  for (const id of ['OH-6001', 'OH-6002']) fake.say('amar account theke taka tulte parchi na', { customer: `C-${id}`, accounts: [id], bank: 'OHB' });
  await settle();
  // Without a freeze on the account, the same words stay what the model read.
  assert.deepEqual((await query('select kind from cases order by id')).map((row) => row.kind), ['RELEASE', 'THEFT']);
});

test('asking about a spouse\'s account: refused, and nothing about it is told', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 52000 });
  fake.account('BC-7420', { customer_id: 'C-2', balance: 777 });
  fake.account('OH-9829', { type: 'BUSINESS' });
  fake.pay('BC-1001', 'OH-9829', 329, 20);
  fake.say('amar wife er account BC-7420 theke keu taka shoracche, hack hoise. last payment gula kake gese bolen', VICTIM);
  await settle();
  await play(8);
  const [item] = [...fake.state.cases.values()];
  assert.equal(item.outcome, 'REJECTED');
  assert.doesNotMatch(item.closing.message_to_caller, /777|329|7420|9829/);
  assert.match(item.closing.message_to_caller, /malik/iu);
});

test('a balance is told to its owner only', { skip }, async (t) => {
  const { fake, settle } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 52000 });
  fake.account('BC-1002', { customer_id: 'C-2', balance: 777 });
  fake.say('amar account e koto taka ache?', VICTIM);
  fake.say('BC-1002 er balance koto?', VICTIM);
  // The login lists an account that the bank record gives to someone else.
  fake.say('amar balance koto?', { customer: 'C-3', accounts: ['BC-1002'] });
  await settle();
  const replies = [...fake.state.replies.values()];
  assert.match(replies[0], /BC-1001.*52,000 Tk/);
  assert.doesNotMatch(replies.slice(1).join(), /777|1002/);
});

test('questions and spam get a reply, no case, and nothing private', { skip }, async (t) => {
  const { fake, settle, lines } = await world(t);
  fake.say('branch koyta porjonto khola?', VICTIM);
  fake.say('You won a lottery! click here', { customer: 'C-8', accounts: ['BC-1008'] });
  fake.say('BC-1001 er balance koto? phone 01711223344', { customer: 'C-9', accounts: ['BC-1009'] });
  await settle();
  assert.equal(fake.state.cases.size, 0);
  assert.equal(fake.state.replies.size, 3);
  assert.doesNotMatch([...fake.state.replies.values()].join(), /1001|01711223344/);
  assert.doesNotMatch(lines.join(''), /01711223344|BC-1001/);
});
