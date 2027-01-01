import assert from 'node:assert/strict';
import test from 'node:test';
import { skip } from './helpers/database.js';
import { asleep, VICTIM, world } from './helpers/world.js';

for (const [name, fault, ignoreKeys] of /** @type {const} */ ([
  ['the answer is lost but the request arrived', 'LOSE', false], ['the request never arrived', 'MISS', false],
  ['the bank is down', 'DOWN', false], ['the answer is lost and the bank ignores keys', 'LOSE', true],
])) {
  test(`checks 2-3: one freeze when ${name}, also after a restart`, { skip }, async (t) => {
    const { fake, settle, play, query, restart } = await world(t);
    fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
    fake.account('DW-2001', { monthly: asleep });
    fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
    fake.state.ignoreKeys = ignoreKeys;
    fake.pay('BC-1001', 'DW-2001', 30000, 5);
    let faults = 2;
    fake.state.fault = (/** @type {any} */ body) => (body.type === 'REQUEST_FREEZE' && faults-- > 0 ? fault : null);
    fake.say('30,000 taka chole gese, ami pathai nai', VICTIM);
    await settle();
    await play(7);
    restart();
    await play(36);
    const freezes = [...fake.state.freezes.values()];
    assert.deepEqual(freezes.map((f) => [f.account_id, f.amount]), [['DW-2001', 30000]]);
    assert.equal([...fake.state.cases.values()][0].outcome, 'RECOVERED');
    assert.equal((await query('select * from holds')).length, 1);
    const [{ sum }] = await query('select sum(amount)::text from allocations');
    assert.equal(sum, '30000');
  });
}

test('check 5: two victims, one account, and never more than the balance or either loss', { skip }, async (t) => {
  const { fake, settle, play, query } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('OH-1002', { customer_id: 'C-2', balance: 100000 });
  fake.account('DW-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.pay('BC-1001', 'DW-2001', 50000, 9);
  fake.pay('OH-1002', 'DW-2001', 40000, 8);
  fake.pay('DW-2001', 'CASH', 30000, 7);
  fake.say('50,000 taka chole gese, ami pathai nai', VICTIM);
  fake.say('40,000 taka chole gese, ami pathai nai', { customer: 'C-2', accounts: ['OH-1002'], bank: 'OHB' });
  await settle();
  await play(45);
  const total = [...fake.state.freezes.values()].reduce((sum, f) => sum + f.amount, 0);
  assert.equal(total, 60000);
  const rows = await query('select t.amount::text as loss, coalesce(sum(a.amount), 0)::text as held from thefts t left join allocations a on a.theft_id = t.id group by t.id');
  for (const row of rows) assert.ok(BigInt(row.held) <= BigInt(row.loss));
  assert.deepEqual([...fake.state.cases.values()].map((item) => item.outcome).sort(), ['PARTIAL', 'RECOVERED']);
});

test('a temporary freeze is extended until the police report comes, then confirmed', { skip }, async (t) => {
  const { fake, settle, play, query } = await world(t, { policeReport: { transfers: ['TX-1000001'], amounts: ['60000'] } });
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('NB-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.state.answers.POLICE_REPORT = 'LATER';
  fake.pay('BC-1001', 'NB-2001', 60000, 5);
  fake.say('60,000 taka chole gese, ami pathai nai', VICTIM);
  await settle();
  await play(45);
  const [freeze] = [...fake.state.freezes.values()];
  assert.deepEqual([fake.state.freezes.size, freeze.kind, freeze.status], [1, 'TEMPORARY', 'ACTIVE']);
  fake.emit({ kind: 'CALLER_UPDATE', message_id: 'MSG-2', info: 'POLICE_REPORT', evidence_id: 'ST-90', text: 'GD copy', attachments: [{ id: 'F-1', name: 'gd.pdf' }] });
  await settle();
  await play(8);
  assert.deepEqual([freeze.kind, freeze.status], ['PERMANENT', 'ACTIVE']);
  assert.ok([...fake.state.actions.values()].find((a) => a.type === 'CONFIRM_FREEZE').request.evidence.includes('F-1'));
  assert.equal([...fake.state.cases.values()][0].outcome, 'RECOVERED');
  // Extending is not new money.
  assert.equal((await query('select sum(amount)::text as sum from allocations'))[0].sum, '60000');
});

test('a freeze that lapsed is asked for again', { skip }, async (t) => {
  const { fake, settle, play } = await world(t);
  fake.account('BC-1001', { customer_id: 'C-1', balance: 100000 });
  fake.account('NB-2001', { monthly: asleep });
  fake.state.answers.HOW_IT_HAPPENED = 'ami pathai nai';
  fake.state.answers.POLICE_REPORT = 'LATER';
  fake.pay('BC-1001', 'NB-2001', 60000, 5);
  fake.say('60,000 taka chole gese, ami pathai nai', VICTIM);
  await settle();
  await play(12);
  const freeze = fake.state.freezes.get('FZ-1');
  freeze.status = 'LAPSED';
  fake.emit({ kind: 'FREEZE_LAPSED', freeze_id: 'FZ-1', account_id: 'NB-2001', amount: 60000 });
  await settle();
  await play(8);
  assert.equal(fake.state.freezes.get('FZ-2').status, 'ACTIVE');
});

test('the story ends the claim after we froze: the freeze is undone before the case closes', { skip }, async (t) => {
  // The first message sounds like a theft. Together with the story it is a quarrel over goods.
  const askModel = async (/** @type {any} */ { user, task, model }) => ({
    data: {
      kind: user.includes('freeze keno') ? 'UNFREEZE_REQUEST' : user.includes('Asked what happened') ? 'PURCHASE_DISPUTE' : 'UNAUTHORIZED',
      lost: null, more_lost: [], transfer: null, own: null, other: null, victim: 'UNKNOWN', injection: false,
    },
    usage: { task, model, ok: true, tokensIn: 1, tokensOut: 1, cost: '0.0001', ms: 1 },
  });
  for (const [receiver, customer, released] of /** @type {const} */ ([['OH-2001', 'C-1', true], ['DW-2001', 'C-2', false]])) {
    const { fake, settle, play, query } = await world(t, { askModel });
    fake.account('BC-1001', { customer_id: customer, balance: 100000 });
    fake.account(receiver, { customer_id: 'C-9', monthly: asleep });
    // Earlier strangers' money, so that two signs allow a freeze at once.
    for (const ago of [50, 40]) {
      fake.pay(`BC-90${ago}`, receiver, 9000, ago);
      fake.pay(receiver, 'CASH', 8800, ago - 5);
    }
    fake.state.answers.HOW_IT_HAPPENED = 'akta phone kinlam, delivery dey nai';
    fake.pay('BC-1001', receiver, 20000, 5);
    // The money is on the run, so the freeze does not wait for the story.
    fake.pay(receiver, 'CASH', 2000, 2);
    fake.say('20,000 taka chole gese', { customer, accounts: ['BC-1001'] });
    await settle();
    await play(12);
    const [item] = [...fake.state.cases.values()];
    assert.equal(item.outcome, 'REJECTED');
    assert.equal(fake.state.freezes.get('FZ-1').status, released ? 'RELEASED' : 'ACTIVE');
    if (released) continue;
    // Doel needs the owner's own statement. When the owner asks, it is lifted.
    assert.match(item.closing.report_to_bank, /FZ-1/);
    assert.equal((await query(`select count(*)::int as n from steps where title like 'The freeze FZ-1 should end'`))[0].n, 1);
    fake.state.answers.SOURCE_OF_MONEY = 'phone bikrir taka';
    fake.emit({
      kind: 'MESSAGE', id: 'MSG-900', bank: 'DOEL', text: 'amar wallet freeze keno', transfer_ref: null, attachments: [], customer: { id: 'C-9', name: 'Owner', accounts: [receiver] },
    });
    await settle();
    await play(9);
    assert.equal(fake.state.freezes.get('FZ-1').status, 'RELEASED');
    assert.equal(fake.state.cases.get('K-2').outcome, 'RELEASED');
  }
});
