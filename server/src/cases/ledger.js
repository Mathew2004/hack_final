import { POLICY } from './policy.js';

/**
 * Where could the stolen money be? (V3 §7C)
 *
 * Stolen money leaves an account before clean money, oldest arrival first. A hold that the bank
 * accepted stays put, so a later payment never makes it "too large". Beside that estimate we keep
 * a lower bound: the stolen money that must be there even if clean money stayed.
 *
 * @typedef {{ ref: string, at: number, amount: bigint, from: string | null, to: string | null }} Transfer
 *   `CASH` stands for cash, `null` for an account we cannot see.
 * @typedef {{ id: number, ref: string, victimAccounts: string[] }} Theft
 * @typedef {{ account: string, theftId: number, amount: bigint }} Pin a hold, or one theft's part of it
 * @typedef {{ tracked: bigint, safe: bigint, low: bigint, held: bigint, holdShort: bigint }} Share
 *   `tracked` is free to move, `safe` is the smallest `tracked` over all possible orders, and
 *   `holdShort` is the part of a hold that no traced money ever reached.
 * @typedef {{ theftId: number, ref: string, amount: bigint, at: number, account: string, other: string | null }} Move
 * @typedef {{ loss: bigint, free: bigint, held: bigint, cash: bigint, returned: bigint, hidden: bigint }} Totals
 * @typedef {{
 *   accounts: Map<string, { shares: Map<number, Share>, ambiguous: boolean }>,
 *   totals: Map<number, Totals>, arrivals: Move[], departures: Move[]
 * }} Ledger
 */

const CASH = 'CASH';
/** @param {bigint} a @param {bigint} b */
const min = (a, b) => (a < b ? a : b);
/** @param {bigint} value */
const positive = (value) => (value > 0n ? value : 0n);

/**
 * @template K
 * @param {Map<K, bigint>} map @param {K} key @param {bigint} amount
 */
const add = (map, key, amount) => map.set(key, (map.get(key) ?? 0n) + amount);

/**
 * @param {{
 *   thefts: Theft[], transfers: Transfer[], pins?: Pin[], balances?: Map<string, bigint>, stops?: Set<string>, maxOrders?: number
 * }} input
 *   `balances` holds the current balance of each account whose transfers since the theft are complete.
 *   Money is not followed beyond `stops`: an honest shop pays its suppliers from its own money
 * @returns {Ledger}
 */
export function buildLedger({ thefts, transfers, pins = [], balances = new Map(), stops = new Set(), maxOrders = POLICY.maxOrders }) {
  const unique = [...new Map(transfers.map((t) => [t.ref, t])).values()]
    .sort((a, b) => a.at - b.at || (a.ref < b.ref ? -1 : 1));
  const seeds = new Map(thefts.map((theft) => [theft.ref, theft]));
  const trail = reach(unique, new Set(seeds.keys()), stops);
  const { orders, unresolved } = possibleOrders(unique, trail, seeds, stops, maxOrders);
  const opening = openingBalances(unique, balances);

  const plays = orders.map((order) => play(order, seeds, pins, opening, stops));
  const feasible = plays.filter((result) => result.feasible);
  const results = feasible.length ? feasible : plays;
  const shown = results[0];

  // Everything that an unresolved order can touch later is in doubt too.
  const doubtful = reach(unique, new Set(unresolved.map((t) => t.ref)), stops);
  for (const transfer of unresolved) if (transfer.from) doubtful.set(transfer.from, transfer.at);

  /** @type {Ledger['accounts']} */
  const accounts = new Map();
  // An account with a hold is listed even if no traced money ever reached it.
  for (const account of new Set([...trail.keys(), ...pins.map((pin) => pin.account)])) {
    /** @type {Map<number, Share>} */
    const shares = new Map();
    for (const theft of thefts) {
      const key = `${account}|${theft.id}`;
      const pinned = pins.filter((pin) => pin.account === account && pin.theftId === theft.id)
        .reduce((sum, pin) => sum + pin.amount, 0n);
      const tracked = shown.free.get(key) ?? 0n;
      const arrived = results.some((result) => result.reached.has(key));
      if (!arrived && pinned === 0n) continue;
      const safest = results.map((result) => result.free.get(key) ?? 0n).reduce(min);
      const bestHeld = results.map((result) => result.held.get(key) ?? 0n).reduce((a, b) => (a > b ? a : b));
      shares.set(theft.id, {
        tracked,
        safe: doubtful.has(account) ? 0n : safest,
        low: results.map((result) => result.low.get(key) ?? 0n).reduce(min),
        held: shown.held.get(key) ?? 0n,
        holdShort: pinned - bestHeld,
      });
    }
    if (shares.size) accounts.set(account, { shares, ambiguous: doubtful.has(account) });
  }

  const totals = new Map(thefts.map((theft) => [theft.id, totalsOf(theft.id, shown)]));
  for (const total of totals.values()) {
    // Money is never lost or invented, to the taka.
    if (total.loss !== total.free + total.held + total.cash + total.returned + total.hidden) {
      throw new Error('LEDGER_BROKEN');
    }
  }
  return { accounts, totals, arrivals: shown.arrivals, departures: shown.departures };
}

/**
 * Accounts that money from these transfers could have reached, with the earliest time.
 * @param {Transfer[]} transfers in time order @param {Set<string>} starts @param {Set<string>} stops
 */
function reach(transfers, starts, stops) {
  /** @type {Map<string, number>} */
  const reached = new Map();
  // Two passes over equal times would miss a chain, so repeat until nothing is added.
  for (let size = -1; size !== reached.size;) {
    size = reached.size;
    for (const t of transfers) {
      const carries = starts.has(t.ref)
        || (t.from !== null && t.from !== CASH && !stops.has(t.from) && (reached.get(t.from) ?? Infinity) <= t.at);
      if (carries && t.to && t.to !== CASH && !(Number(reached.get(t.to)) <= t.at)) reached.set(t.to, t.at);
    }
  }
  return reached;
}

/**
 * Transfers in the same city minute have no known order, so list every possible one.
 * @param {Transfer[]} transfers @param {Map<string, number>} trail
 * @param {Map<string, Theft>} seeds @param {Set<string>} stops @param {number} maxOrders
 * @returns {{ orders: Transfer[][], unresolved: Transfer[] }}
 */
function possibleOrders(transfers, trail, seeds, stops, maxOrders) {
  /** Only these can carry traced money. The rest go first within their minute. @param {Transfer} t */
  const carries = (t) => seeds.has(t.ref) || (t.from !== null && !stops.has(t.from) && (trail.get(t.from) ?? Infinity) <= t.at);
  /** @type {Transfer[][][]} each block is a list of possible arrangements */
  const blocks = [];
  /** @type {Transfer[]} */
  const unresolved = [];
  let count = 1;

  for (let i = 0; i < transfers.length;) {
    let end = i;
    while (end < transfers.length && transfers[end].at === transfers[i].at) end += 1;
    const minute = transfers.slice(i, end);
    blocks.push([minute.filter((t) => !carries(t))]);
    for (const group of connected(minute.filter(carries))) {
      const size = factorial(group.length);
      if (count * size > maxOrders) {
        unresolved.push(...group);
        blocks.push([group]);
      } else {
        count *= size;
        blocks.push(permutations(group));
      }
    }
    i = end;
  }
  /** @type {Transfer[][]} */
  let orders = [[]];
  for (const block of blocks) orders = orders.flatMap((order) => block.map((part) => [...order, ...part]));
  return { orders, unresolved };
}

/** Split into groups that share an account. Order matters only inside a group. @param {Transfer[]} transfers */
function connected(transfers) {
  /** @type {{ names: Set<string>, items: Transfer[] }[]} */
  let groups = [];
  for (const item of transfers) {
    const names = new Set([item.from, item.to].filter((name) => name !== null && name !== CASH).map(String));
    const touching = groups.filter((group) => [...names].some((name) => group.names.has(name)));
    groups = groups.filter((group) => !touching.includes(group));
    groups.push({
      names: new Set([...names, ...touching.flatMap((group) => [...group.names])]),
      items: [...touching.flatMap((group) => group.items), item],
    });
  }
  return groups.map((group) => group.items);
}

/** Capped, because the exact size of a huge group does not matter. @param {number} n */
const factorial = (n) => {
  let result = 1;
  for (let i = 2; i <= n && result < 1e6; i += 1) result *= i;
  return result;
};

/** @template T @param {T[]} items @returns {T[][]} */
function permutations(items) {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

/** Walk back from the balance now. @param {Transfer[]} transfers @param {Map<string, bigint>} balances */
function openingBalances(transfers, balances) {
  const opening = new Map(balances);
  for (const t of transfers) {
    if (t.to && opening.has(t.to)) add(opening, t.to, -t.amount);
    if (t.from && opening.has(t.from)) add(opening, t.from, t.amount);
  }
  return opening;
}

/**
 * One pass in one order.
 * @param {Transfer[]} order @param {Map<string, Theft>} seeds @param {Pin[]} pins
 * @param {Map<string, bigint>} opening @param {Set<string>} stops
 */
function play(order, seeds, pins, opening, stops) {
  /** @type {Map<string, { theftId: number, amount: bigint }[]>} */
  const lots = new Map();
  const balance = new Map(opening);
  const [free, held, low, room] = Array.from({ length: 4 }, () => /** @type {Map<string, bigint>} */ (new Map()));
  const [loss, cash, returned, hidden] = Array.from({ length: 4 }, () => /** @type {Map<number, bigint>} */ (new Map()));
  /** @type {Set<string>} */
  const reached = new Set();
  /** @type {Move[]} */
  const arrivals = [];
  /** @type {Move[]} */
  const departures = [];
  const thefts = [...seeds.values()];
  let feasible = true;
  for (const pin of pins) add(room, `${pin.account}|${pin.theftId}`, pin.amount);

  for (const t of order) {
    const seed = seeds.get(t.ref);
    const before = t.from === null ? undefined : balance.get(t.from);
    if (before !== undefined && before < t.amount) feasible = false;

    /** @type {{ theftId: number, amount: bigint }[]} */
    const moved = [];
    if (seed) {
      moved.push({ theftId: seed.id, amount: t.amount });
      add(loss, seed.id, t.amount);
    } else if (t.from && t.from !== CASH) {
      const queue = lots.get(t.from) ?? [];
      for (let left = t.amount; left > 0n && queue.length;) {
        const part = min(left, queue[0].amount);
        moved.push({ theftId: queue[0].theftId, amount: part });
        add(free, `${t.from}|${queue[0].theftId}`, -part);
        queue[0].amount -= part;
        left -= part;
        if (queue[0].amount === 0n) queue.shift();
      }
      for (const { theftId, amount } of moved) {
        departures.push({ theftId, ref: t.ref, amount, at: t.at, account: t.from, other: t.to });
      }
    }

    for (const theft of thefts) moveLow(t, theft, seed, before);

    for (const { theftId, amount } of moved) {
      const theft = thefts.find((item) => item.id === theftId);
      if (t.to === CASH) add(cash, theftId, amount);
      else if (t.to === null) add(hidden, theftId, amount);
      else if (theft?.victimAccounts.includes(t.to)) add(returned, theftId, amount);
      else {
        const key = `${t.to}|${theftId}`;
        reached.add(key);
        arrivals.push({ theftId, ref: t.ref, amount, at: t.at, account: t.to, other: t.from });
        const pinned = min(amount, room.get(key) ?? 0n);
        if (pinned > 0n) {
          add(held, key, pinned);
          add(room, key, -pinned);
        }
        if (amount > pinned) {
          add(free, key, amount - pinned);
          if (!stops.has(t.to)) lots.set(t.to, [...lots.get(t.to) ?? [], { theftId, amount: amount - pinned }]);
        }
      }
    }
    if (t.from && balance.has(t.from)) add(balance, t.from, -t.amount);
    if (t.to && balance.has(t.to)) add(balance, t.to, t.amount);
  }
  return { free, held, low, loss, cash, returned, hidden, reached, arrivals, departures, feasible };

  /**
   * The next account is credited only with what clean money could not have covered.
   * @param {Transfer} t @param {Theft} theft @param {Theft | undefined} seed @param {bigint | undefined} before
   */
  function moveLow(t, theft, seed, before) {
    let carried = 0n;
    if (seed) carried = seed.id === theft.id ? t.amount : 0n;
    else if (t.from) {
      const key = `${t.from}|${theft.id}`;
      const here = low.get(key) ?? 0n;
      if (before !== undefined) carried = min(here, positive(t.amount - (before - here)));
      low.set(key, positive(here - t.amount));
    }
    if (t.to && t.to !== CASH && carried > 0n && !theft.victimAccounts.includes(t.to)) {
      add(low, `${t.to}|${theft.id}`, carried);
    }
  }
}

/** @param {number} id @param {ReturnType<typeof play>} result @returns {Totals} */
function totalsOf(id, result) {
  /** @param {Map<string, bigint>} map */
  const sum = (map) => [...map].reduce((total, [key, amount]) => (key.endsWith(`|${id}`) ? total + amount : total), 0n);
  return {
    loss: result.loss.get(id) ?? 0n, free: sum(result.free), held: sum(result.held),
    cash: result.cash.get(id) ?? 0n, returned: result.returned.get(id) ?? 0n, hidden: result.hidden.get(id) ?? 0n,
  };
}
