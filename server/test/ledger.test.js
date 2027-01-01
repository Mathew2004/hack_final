import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLedger } from '../src/cases/ledger.js';

/** @param {string} ref @param {number} at @param {string | null} from @param {string | null} to @param {bigint} amount */
const move = (ref, at, from, to, amount) => ({ ref, at, from, to, amount });
const theft = { id: 1, ref: 'S', victimAccounts: ['V'] };
/** @param {ReturnType<typeof buildLedger>} ledger @param {string} account @param {number} [id] */
const share = (ledger, account, id = 1) => ledger.accounts.get(account)?.shares.get(id);

test('V3 §7C example: 30,000 and 20,000 with both lower bounds at zero', () => {
  const ledger = buildLedger({
    thefts: [theft],
    transfers: [
      move('S', 1, 'V', 'A', 50000n), move('c', 0, 'X', 'A', 100000n),
      move('b', 2, 'A', 'B', 30000n), move('d', 3, 'A', 'C', 40000n),
    ],
    balances: new Map([['A', 80000n]]),
  });
  assert.equal(share(ledger, 'A')?.tracked, 0n);
  assert.deepEqual([share(ledger, 'B')?.tracked, share(ledger, 'B')?.low], [30000n, 0n]);
  assert.deepEqual([share(ledger, 'C')?.tracked, share(ledger, 'C')?.low], [20000n, 0n]);
});

test('the lower bound follows money that clean funds could not cover', () => {
  const ledger = buildLedger({
    thefts: [theft], balances: new Map([['A', 1000n]]),
    transfers: [move('S', 1, 'V', 'A', 50000n), move('b', 2, 'A', 'B', 51000n)],
  });
  assert.equal(share(ledger, 'B')?.low, 49000n);
});

test('cash, returns and hidden accounts end the trail and keep the sum', () => {
  const ledger = buildLedger({
    thefts: [theft],
    transfers: [
      move('S', 1, 'V', 'A', 100n), move('a', 2, 'A', 'CASH', 40n),
      move('b', 3, 'A', 'V', 10n), move('c', 4, 'A', null, 20n),
    ],
  });
  assert.deepEqual(ledger.totals.get(1), { loss: 100n, free: 30n, held: 0n, cash: 40n, returned: 10n, hidden: 20n });
});

test('check 5h: a hold stays put, so a small payment never makes it too large', () => {
  const transfers = [
    move('S', 1, 'V', 'A', 50000n), move('x', 2, 'A', 'B', 1n), move('y', 3, 'A', 'B', 100n),
  ];
  const ledger = buildLedger({ thefts: [theft], transfers, pins: [{ account: 'A', theftId: 1, amount: 50000n }] });
  assert.deepEqual([share(ledger, 'A')?.held, share(ledger, 'A')?.holdShort, share(ledger, 'A')?.tracked], [50000n, 0n, 0n]);
  assert.equal(share(ledger, 'B'), undefined);

  // A late record shows that the stolen money went elsewhere. Only this makes the hold unsupported.
  const corrected = buildLedger({
    thefts: [theft], transfers: [move('S', 1, 'V', 'Z', 50000n)], pins: [{ account: 'A', theftId: 1, amount: 50000n }],
  });
  assert.equal(share(corrected, 'A')?.holdShort, 50000n);
});

test('the trail ends at an honest shop, so its suppliers never look involved', () => {
  const ledger = buildLedger({
    thefts: [theft], stops: new Set(['SHOP']),
    transfers: [move('S', 1, 'V', 'SHOP', 500n), move('a', 2, 'SHOP', 'SUPPLIER', 400n), move('b', 3, 'SUPPLIER', 'X', 400n)],
  });
  assert.equal(share(ledger, 'SHOP')?.tracked, 500n);
  assert.deepEqual([...ledger.accounts.keys()], ['SHOP']);
  assert.equal(ledger.departures.length, 0);
});

test('payments in the same minute allow only what is right in every order', () => {
  const ledger = buildLedger({
    thefts: [theft],
    transfers: [move('S', 1, 'V', 'A', 50000n), move('b', 2, 'A', 'B', 50000n), move('c', 2, 'A', 'C', 50000n)],
  });
  assert.equal(share(ledger, 'B')?.safe, 0n);
  assert.equal(share(ledger, 'C')?.safe, 0n);

  // A known balance rules out the order in which the account would go below zero.
  const known = buildLedger({
    thefts: [theft], balances: new Map([['A', 0n]]),
    transfers: [move('S', 1, 'V', 'A', 50000n), move('b', 1, 'A', 'B', 50000n)],
  });
  assert.equal(share(known, 'B')?.safe, 50000n);
});

test('too many orders: nothing that depends on them may be frozen', () => {
  const outs = ['B', 'C', 'D', 'E', 'F', 'G'].map((to, i) => move(`o${i}`, 2, 'A', to, 20n));
  const ledger = buildLedger({ thefts: [theft], transfers: [move('S', 1, 'V', 'A', 50n), ...outs] });
  for (const account of ['A', 'B', 'G']) assert.equal(share(ledger, account)?.safe ?? 0n, 0n);
});

test('check 5: random graphs never lose a taka or overstate the lower bound', () => {
  let seed = 7;
  /** @param {number} n */
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const names = ['A', 'B', 'C', 'D', 'CASH', 'V', 'W'];
  for (let round = 0; round < 3000; round += 1) {
    const thefts = [theft, { id: 2, ref: 'T', victimAccounts: ['W'] }];
    /** @type {Map<string, bigint>} */
    const balance = new Map(names.map((name) => [name, BigInt(random(500))]));
    /** The truth: how much of each account is stolen, when a random mix moves. @type {Map<string, bigint>} */
    const stolen = new Map();
    const transfers = [];
    for (let i = 0; i < 8; i += 1) {
      const ref = i === 0 ? 'S' : i === 3 ? 'T' : `m${i}`;
      const from = ref === 'S' ? 'V' : ref === 'T' ? 'W' : names[random(4)];
      const to = names[random(ref.length === 1 ? 4 : 6)];
      const have = from === 'V' || from === 'W' ? 1000n : balance.get(from) ?? 0n;
      const amount = BigInt(random(300) + 1);
      if (from === to || amount > have) { if (ref.length === 1) i -= 1; continue; }
      const dirty = stolen.get(from) ?? 0n;
      const clean = (balance.get(from) ?? 0n) - dirty;
      // Any split between clean and stolen is possible. Pick one at random.
      const least = amount > clean ? amount - clean : 0n;
      const most = dirty < amount ? dirty : amount;
      const part = ref.length === 1 ? amount : least + BigInt(random(Number(most - least) + 1));
      if (ref.length > 1) stolen.set(from, dirty - part);
      if (to !== 'CASH' && to !== 'V' && to !== 'W') stolen.set(to, (stolen.get(to) ?? 0n) + part);
      balance.set(from, have - amount);
      balance.set(to, (balance.get(to) ?? 0n) + amount);
      transfers.push(move(ref, i, from, to, amount));
    }
    const known = new Map([...balance].filter(([name]) => name.length === 1 && !['V', 'W'].includes(name)));
    const ledger = buildLedger({ thefts, transfers, balances: known });
    for (const [account, { shares }] of ledger.accounts) {
      for (const one of shares.values()) {
        assert.ok(one.safe <= one.tracked);
        assert.ok(one.low <= (stolen.get(account) ?? 0n), `round ${round}: ${account}`);
      }
    }
  }
});
