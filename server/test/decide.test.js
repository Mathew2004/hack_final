import assert from 'node:assert/strict';
import test from 'node:test';
import { matchDebits } from '../src/cases/claim.js';
import { allowedAmount, decideFreeze, mayFreezeBeforeStory, decideRelease, judgeClaim, theftOutcome } from '../src/cases/decide.js';
import { accountFindings, claimContradicted, directLink, theftFindings } from '../src/cases/signs.js';

const NOW = Date.parse('2027-01-01T23:30:00+06:00');
const MINUTE = 60000;
const DAY = 86400000;

/** @param {Partial<import('../src/cases/signs.js').Account>} [fields] @returns {import('../src/cases/signs.js').Account} */
const account = (fields = {}) => ({
  id: 'NB-1', bank: 'NEON', full: true, type: 'PERSONAL', opened: NOW - 800 * DAY, customerId: 'C-9',
  simChanged: null, balance: 50000n, ...fields,
  monthly: fields.monthly ?? ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 40000, out: 40000, count: 6 })),
});
/** @param {Partial<Parameters<typeof accountFindings>[0]>} [fields] */
const inspect = (fields = {}) => accountFindings({
  account: account(), history: [], now: NOW, victimAccounts: ['BC-1'], stolenRefs: ['TX-1'],
  dealtBefore: null, otherVictims: 0, departures: [],
  arrivals: [{ theftId: 1, ref: 'TX-1', amount: 50000n, at: NOW - 20 * MINUTE, account: 'NB-1', other: 'BC-1' }], ...fields,
});
const out = { theftId: 1, ref: 'TX-2', amount: 50000n, at: NOW - 15 * MINUTE, account: 'NB-1', other: 'CASH' };

test('check 5d: every combination of signs fits exactly one row', () => {
  /** @type {Record<string, number>} */
  const seen = {};
  for (let own = 0; own <= 5; own += 1) for (let about = 0; about <= 3; about += 1) for (const innocent of ['none', 'weak', 'strong']) {
    const groups = /** @type {const} */ (['MOVEMENT', 'ACCOUNT', 'SENDERS', 'BURST', 'OTHER_REPORTS']);
    const theft = /** @type {const} */ (['ROUTE', 'VICTIM_SIDE', 'POLICE_REPORT']);
    const { verdict } = decideFreeze({
      signs: [
        ...groups.slice(0, own).map((group) => ({ group, about: /** @type {const} */ ('ACCOUNT'), fact: 'x' })),
        ...theft.slice(0, about).map((group) => ({ group, about: /** @type {const} */ ('THEFT'), fact: 'x' })),
      ],
      innocent: innocent === 'none' ? [] : [{ strong: innocent === 'strong', fact: 'Shop' }], unknown: [],
    });
    const expected = innocent === 'strong' || own === 0 ? 'NONE'
      : own + about >= 2 ? 'FREEZE' : innocent === 'none' ? 'HOLD' : 'WAIT';
    assert.equal(verdict, expected, `${own} ${about} ${innocent}`);
    seen[verdict] = (seen[verdict] ?? 0) + 1;
  }
  assert.equal(Object.values(seen).reduce((a, b) => a + b), 72);
});

test('a freeze for good waits for the story, unless the money is on the run or others reported it', () => {
  const sign = (/** @type {import('../src/cases/signs.js').Group} */ group, about = 'ACCOUNT') => ({ group, about: /** @type {'ACCOUNT' | 'THEFT'} */ (about), fact: 'x' });
  const found = (/** @type {ReturnType<typeof sign>[]} */ ...signs) => ({ signs, innocent: [], unknown: [] });
  assert.equal(mayFreezeBeforeStory(found(sign('ACCOUNT'), sign('MOVEMENT')), false), false);
  assert.equal(mayFreezeBeforeStory(found(sign('ACCOUNT'), sign('MOVEMENT')), true), true);
  assert.equal(mayFreezeBeforeStory(found(sign('ACCOUNT'), sign('ROUTE', 'THEFT')), true), true);
  // What only the caller tells us never hurries a freeze.
  assert.equal(mayFreezeBeforeStory(found(sign('ACCOUNT'), sign('VICTIM_SIDE', 'THEFT'), sign('POLICE_REPORT', 'THEFT')), true), false);
  assert.equal(mayFreezeBeforeStory(found(sign('OTHER_REPORTS')), false), true);
});

test('a group counts once, and facts about the theft alone never freeze', () => {
  const twice = { group: /** @type {const} */ ('MOVEMENT'), about: /** @type {const} */ ('ACCOUNT'), fact: 'x' };
  assert.equal(decideFreeze({ signs: [twice, twice], innocent: [], unknown: [] }).verdict, 'HOLD');
  // Check 6d: a burst and a police report, but the money reached an account with no sign of its own.
  const theft = theftFindings({
    victim: account({ id: 'BC-1' }), victimHistory: [], now: NOW, burst: true,
    stolen: { ref: 'TX-1', at: NOW - 20 * MINUTE, amount: 50000n, to: 'NB-1' }, senderForwards: false, policeReport: true,
  });
  assert.equal(theft.signs.length, 2);
  assert.equal(decideFreeze(theft).verdict, 'NONE');
});

test('a new shop that a mule buys from is never frozen for good, whatever happened to the victim', () => {
  const shop = inspect({
    account: account({ type: 'BUSINESS', opened: NOW - 29 * DAY, monthly: [] }),
    arrivals: [{ theftId: 1, ref: 'TX-9', amount: 5000n, at: NOW - 5 * MINUTE, account: 'NB-1', other: 'NB-7' }],
  });
  const theft = theftFindings({
    victim: account({ id: 'BC-1' }), victimHistory: [], now: NOW, senderForwards: true, policeReport: true, burst: true,
    stolen: { ref: 'TX-1', at: NOW - 20 * MINUTE, amount: 50000n, to: 'NB-7' },
  });
  assert.equal(theft.signs.length, 3);
  assert.equal(decideFreeze({ signs: [...shop.signs, ...theft.signs], innocent: [], unknown: [] }).verdict, 'HOLD');
});

test('account facts: new mule, waiting money, shop, earlier dealings', () => {
  const mule = inspect({ account: account({ opened: NOW - 10 * DAY, monthly: [] }), departures: [out] });
  assert.deepEqual(mule.signs.map((s) => s.group), ['ACCOUNT', 'MOVEMENT']);
  const waiting = inspect({ account: account({ opened: NOW - 10 * DAY, monthly: [] }) });
  assert.equal(decideFreeze(waiting).verdict, 'HOLD');

  const busy = ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 900000, out: 880000, count: 120 }));
  const history = Array.from({ length: 12 }, (_, i) => ({ ref: `h${i}`, at: NOW - 40 * DAY, amount: 500n, from: `DW-${i}`, to: 'NB-1' }));
  const shop = inspect({ account: account({ type: 'BUSINESS', monthly: busy }), history, departures: [out] });
  assert.equal(decideFreeze(shop).verdict, 'NONE');

  const friend = inspect({
    account: account({ opened: NOW - 10 * DAY }), departures: [out],
    history: [{ ref: 'old', at: NOW - 9 * DAY, amount: 100n, from: 'BC-1', to: 'NB-1' }],
  });
  assert.equal(decideFreeze(friend).verdict, 'NONE');
  // A test payment minutes earlier is not an ordinary dealing.
  const test = inspect({
    account: account({ opened: NOW - 10 * DAY }), departures: [out],
    history: [{ ref: 'probe', at: NOW - 30 * MINUTE, amount: 10n, from: 'BC-1', to: 'NB-1' }],
  });
  assert.equal(decideFreeze(test).verdict, 'FREEZE');
});

test('an account that slept for months and then got a large payment', () => {
  const asleep = ['2026-07', '2026-08'].map((month) => ({ month, in: 5000, out: 4900, count: 2 }));
  const found = inspect({ account: account({ type: 'STUDENT', monthly: asleep }) });
  assert.deepEqual(found.signs.map((s) => s.group), ['ACCOUNT']);
  // No month at all is listed for an old account: it slept for as long as the bank looks back.
  assert.deepEqual(inspect({ account: account({ monthly: [] }) }).signs.map((s) => s.group), ['ACCOUNT']);
  const awake = ['2026-11', '2026-12'].map((month) => ({ month, in: 45000, out: 40000, count: 6 }));
  assert.equal(inspect({ account: account({ monthly: awake }) }).signs.length, 0);
});

test('check 6g: a new SIM is written down and never counted, on either side (CN-02 §4)', () => {
  const simChanged = NOW - DAY;
  const found = inspect({ account: account({ simChanged }) });
  assert.equal(found.signs.length, 0);
  assert.ok(found.unknown.some((fact) => fact.includes('SIM')));
  const busy = ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 12000, out: 11000, count: 8 }));
  assert.deepEqual(inspect({ account: account({ type: 'SALARY', simChanged, monthly: busy }) }).signs.map((s) => s.group), ['ACCOUNT']);
  const theft = theftFindings({
    victim: account({ id: 'BC-1', simChanged }), victimHistory: [], now: NOW, senderForwards: false, policeReport: false,
    stolen: { ref: 'TX-1', at: NOW - 20 * MINUTE, amount: 50000n, to: 'NB-1' },
  });
  assert.equal(theft.signs.length, 0);
});

test('a burst: paid together with a proven mule, unless it is a shop', () => {
  const quick = inspect({ burstWithMule: true });
  assert.deepEqual(quick.signs.map((s) => s.group), ['BURST']);
  const theft = theftFindings({
    victim: account({ id: 'BC-1' }), victimHistory: [], now: NOW, senderForwards: false, policeReport: false, burst: true,
    stolen: { ref: 'TX-1', at: NOW - 20 * MINUTE, amount: 20000n, to: 'NB-1' },
  });
  assert.equal(decideFreeze({ signs: [...quick.signs, ...theft.signs], innocent: quick.innocent, unknown: [] }).verdict, 'FREEZE');
  assert.equal(inspect({ burstWithMule: true, account: account({ type: 'BUSINESS' }) }).signs.length, 0);
});

test('small change at a known shop does not clear the rest of the money', () => {
  const history = [{ ref: 'old', at: NOW - 30 * DAY, amount: 500n, from: 'NB-1', to: 'SK-1' }];
  const spend = (/** @type {bigint} */ amount) => inspect({ history, departures: [{ theftId: 1, ref: 'b', amount, at: NOW - 5 * MINUTE, account: 'NB-1', other: 'SK-1' }] });
  const cleared = (/** @type {bigint} */ amount) => spend(amount).innocent.some((fact) => /also paid before/u.test(fact.fact));
  assert.deepEqual([cleared(700n), cleared(40000n)], [false, true]);
});

test('which debit: by amount, by the named receiver, and never a guess about someone else', () => {
  const pay = (/** @type {string} */ ref, /** @type {string} */ to, /** @type {bigint} */ amount) => ({ ref, at: NOW - 30 * MINUTE, amount, from: 'BC-1', to });
  const debits = [pay('a', 'NB-1', 50000n), pay('b', 'NB-2', 35000n), pay('c', 'NB-3', 329n)];
  const refs = (/** @type {object} */ input) => matchDebits({ amounts: [], debits, now: NOW, ...input }).map((t) => t.ref);
  assert.deepEqual(refs({ amounts: [50000n] }), ['a']);
  assert.deepEqual(refs({ amounts: [85000n] }), ['a', 'b']);
  assert.deepEqual(refs({ amounts: [99n] }), []);
  // Two stolen payments, one of them named by its ID. And one of two that no record shows.
  assert.deepEqual(refs({ amounts: [50000n, 35000n], lost: [50000n, 35000n], have: [debits[1]] }), ['a']);
  assert.deepEqual(refs({ amounts: [50000n, 77n], lost: [50000n, 77n] }), ['a']);
  assert.deepEqual(refs({ receivers: ['NB-2'] }), ['b']);
  assert.deepEqual(refs({ debits: [debits[2]], guess: true }), ['c']);
  assert.deepEqual(refs({ debits: [debits[2]] }), []);
  assert.deepEqual(refs({ debits: [debits[2]], receivers: ['BC-7420'], guess: true }), []);
  assert.deepEqual(refs({ amounts: [100n], debits: [pay('x', 'NB-1', 100n), pay('y', 'NB-2', 100n)] }), []);
});

test('a month-old private account with 45,000 is more than new. A new shop, or a small sum, is not', () => {
  const ageOnly = (/** @type {string} */ type, /** @type {bigint} */ amount) => inspect({
    account: account({ type, opened: NOW - 33 * DAY, monthly: [] }), arrivals: [{ theftId: 1, ref: 'TX-1', amount, at: NOW - 20 * MINUTE, account: 'NB-1', other: 'BC-1' }],
  }).signs[0].ageOnly;
  assert.deepEqual([ageOnly('PERSONAL', 45000n), ageOnly('PERSONAL', 9000n), ageOnly('BUSINESS', 45000n)], [false, true, true]);
});

test('small sums from new people are not strangers to worry about', () => {
  const history = [1, 2, 3, 4].map((n) => ({ ref: `s${n}`, at: NOW - n * MINUTE, amount: 400n, from: `DW-${n}`, to: 'NB-1' }));
  assert.equal(inspect({ history }).signs.length, 0);
});

test('twice a normal month is sudden only when the bank\'s guide is passed too', () => {
  const monthly = ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 22000, out: 21000, count: 8 }));
  const groups = (/** @type {string} */ type) => inspect({ account: account({ type, monthly }) }).signs.map((s) => s.group);
  assert.deepEqual(groups('SALARY'), ['ACCOUNT']);
  assert.deepEqual(groups('BUSINESS'), []);
});

test('strangers\' money that passed through earlier tonight shows what an account is for', () => {
  const tonight = [3, 2].flatMap((n) => [
    { ref: `in${n}`, at: NOW - (n * 30 + 20) * MINUTE, amount: 9000n, from: `DW-${n}`, to: 'NB-1' },
    { ref: `out${n}`, at: NOW - (n * 30 + 5) * MINUTE, amount: 8500n, from: 'NB-1', to: 'CASH' },
  ]);
  const last = { ref: 'TX-1', at: NOW - 20 * MINUTE, amount: 12000n, from: 'BC-1', to: 'NB-1' };
  const found = inspect({ history: [...tonight, last] });
  assert.deepEqual(found.signs.map((s) => s.group), ['MOVEMENT', 'SENDERS']);
  assert.equal(decideFreeze(found).verdict, 'FREEZE');
  // An agent takes in and pays out strangers' money all day (DW-M02 §3).
  const steady = ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 60000, out: 59000, count: 40 }));
  const agent = inspect({ account: account({ type: 'AGENT', monthly: steady }), history: [...tonight, last] });
  assert.equal(decideFreeze(agent).verdict, 'NONE');
});

test('a direct link needs a fitting story and odd behaviour, never just a new account', () => {
  const beginner = inspect({ account: account({ opened: NOW - 10 * DAY, monthly: [] }), arrivals: [{ theftId: 1, ref: 'TX-1', amount: 5000n, at: NOW, account: 'NB-1', other: 'BC-1' }] });
  assert.deepEqual(directLink({ account: beginner, direct: true, storyFits: true }), []);
  const asleep = inspect({ account: account({ monthly: [{ month: '2026-07', in: 5000, out: 4900, count: 2 }] }) });
  assert.equal(directLink({ account: asleep, direct: true, storyFits: true }).length, 1);
  assert.equal(directLink({ account: asleep, direct: true, storyFits: false }).length, 0);
  assert.equal(directLink({ account: asleep, direct: false, storyFits: true }).length, 0);
  const helped = { ...asleep, innocent: [{ strong: false, fact: 'x' }] };
  assert.equal(directLink({ account: helped, direct: true, storyFits: true }).length, 0);
});

test('a payment to someone the caller paid before is not a theft by them', () => {
  const old = { ref: 'old', at: NOW - 20 * DAY, amount: 5000n, from: 'BC-1', to: 'NB-1' };
  assert.equal(claimContradicted([inspect({ history: [old] })]), true);
  assert.equal(claimContradicted([inspect()]), false);
  assert.equal(claimContradicted([]), false);
  // Unless that account passes stolen money on.
  assert.equal(claimContradicted([inspect({ history: [old], departures: [out] })]), false);
});

test('check 6b: a limited view adds unknowns, never weight', () => {
  const limited = inspect({ account: account({ full: false, customerId: null, balance: null }) });
  assert.equal(limited.signs.length, 0);
  assert.ok(limited.unknown.length >= 2);
  assert.equal(inspect({ account: null }).signs.length, 0);
});

test('claims, amounts and outcomes', () => {
  assert.equal(judgeClaim({ kind: 'DECEIVED', debitVerified: true }), 'CREDIBLE');
  assert.equal(judgeClaim({ kind: 'DECEIVED', debitVerified: false }), 'UNCLEAR');
  assert.equal(judgeClaim({ kind: 'OWN_MISTAKE', debitVerified: true }), 'NOT_THEFT');

  const base = { safe: 50000n, loss: 85000n, cash: 0n, returned: 0n, claimed: 0n, balance: 60000n, lockedHere: 0n };
  assert.equal(allowedAmount(base), 50000n);
  assert.equal(allowedAmount({ ...base, lockedHere: 50000n }), 10000n);
  assert.equal(allowedAmount({ ...base, claimed: 80000n }), 5000n);
  assert.equal(allowedAmount({ ...base, balance: null, cash: 90000n }), 0n);

  const facts = { duplicate: false, rejected: false, loss: 100n, saved: 0n };
  assert.equal(theftOutcome(facts), 'LOST');
  assert.equal(theftOutcome({ ...facts, saved: 40n }), 'PARTIAL');
  assert.equal(theftOutcome({ ...facts, saved: 100n }), 'RECOVERED');
  assert.equal(theftOutcome({ ...facts, rejected: true }), 'REJECTED');
  assert.equal(theftOutcome({ ...facts, duplicate: true }), 'DUPLICATE');
});

test('check 6e: our wrong freeze, a right one, and freezes from an earlier shift', () => {
  const ours = { ours: true, holdShort: 0n, signs: 2, tracedHere: true, explained: false };
  assert.equal(decideRelease({ ...ours, verdict: 'NONE' }).release, true);
  assert.equal(decideRelease({ ...ours, verdict: 'FREEZE' }).release, false);
  assert.equal(decideRelease({ ...ours, verdict: 'FREEZE', holdShort: 1n }).release, true);
  const earlier = { ours: false, verdict: null, holdShort: 0n, signs: 0, tracedHere: false, explained: true };
  assert.equal(decideRelease(earlier).release, true);
  assert.equal(decideRelease({ ...earlier, signs: 1 }).release, false);
  assert.deepEqual([decideRelease({ ...earlier, explained: false }).release, decideRelease({ ...earlier, explained: false }).unsure], [false, true]);
});
