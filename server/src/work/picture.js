import { and, eq, inArray } from 'drizzle-orm';
import { combine, decideFreeze } from '../cases/decide.js';
import { buildLedger } from '../cases/ledger.js';
import { POLICY } from '../cases/policy.js';
import { accountFindings, directLink, forwards, theftFindings } from '../cases/signs.js';
import { orm } from '../db/drizzle.js';
import { allocations, holds, thefts, transfers } from '../db/schema.js';

/** A hold in one of these states locks money. */
export const LIVE = /** @type {('STARTING' | 'ACTIVE' | 'UNDER_REVIEW')[]} */ (['STARTING', 'ACTIVE', 'UNDER_REVIEW']);

/**
 * @typedef {typeof thefts.$inferSelect & { at: number, to: string | null }} TheftRow
 * @typedef {{
 *   view: import('./lookups.js').AccountView, findings: import('../cases/signs.js').Findings,
 *   decision: import('../cases/decide.js').Decision, arrivals: import('../cases/ledger.js').Move[],
 *   shares: Map<number, import('../cases/ledger.js').Share>
 * }} Judged `shares` and `arrivals` are for this case's thefts only
 * @typedef {{
 *   thefts: TheftRow[], ledger: import('../cases/ledger.js').Ledger, accounts: Map<string, Judged>, gaps: string[]
 * }} Picture `gaps` are accounts that we could not read now
 */

/**
 * Follow the money of one case and judge every account it reached.
 * @param {{ pool: import('pg').Pool, lookups: import('./lookups.js').Lookups }} deps
 * @param {{
 *   clock: import('./clock.js').RunClock, caseId: number, victimAccounts: string[], policeReport: boolean, storyFits: boolean, explained?: Set<string>
 * }} about `storyFits`: the caller told what happened, and it is still a theft
 * @returns {Promise<Picture>}
 */
export async function buildPicture({ pool, lookups }, { clock, caseId, victimAccounts, policeReport, storyFits, explained = new Set() }) {
  const db = orm(pool);
  const rows = await db.select({ theft: thefts, at: transfers.at, to: transfers.toAccount }).from(thefts)
    .innerJoin(transfers, and(eq(transfers.runId, thefts.runId), eq(transfers.ref, thefts.transferRef)))
    .where(eq(thefts.runId, clock.id));
  const all = rows.map(({ theft, at, to }) => ({ ...theft, at: at.getTime(), to }));
  const own = all.filter((theft) => theft.caseId === caseId);
  const ownIds = new Set(own.map((theft) => theft.id));
  const pins = (await db.select({ account: holds.accountId, theftId: allocations.theftId, amount: allocations.amount })
    .from(allocations).innerJoin(holds, eq(holds.id, allocations.holdId))
    .where(and(eq(holds.runId, clock.id), inArray(holds.status, LIVE))));

  const victims = new Map(await Promise.all([...new Set(own.map((theft) => theft.victimAccount))]
    .map(async (id) => /** @type {const} */ ([id, await lookups.account(clock, id)]))));
  /** @type {Map<string, import('./lookups.js').AccountView>} */
  const views = new Map();
  /** @type {Set<string>} */
  const stops = new Set();
  /** @type {Set<string>} */
  const gaps = new Set();
  /** Thefts that share an account with ours also share its ledger. @type {TheftRow[]} */
  let joined = own;
  let ledger = buildLedger({ thefts: [], transfers: [] });
  let asked = new Set(own.flatMap((theft) => (theft.to && theft.to !== 'CASH' ? [theft.to] : [])));

  for (let changed = own.length > 0; changed;) {
    const since = Math.min(...joined.map((theft) => theft.at));
    const wanted = [...asked].filter((id) => !views.has(id) && !gaps.has(id));
    await Promise.all(wanted.map(async (id) => {
      const view = await lookups.account(clock, id, since);
      if (!view || view.stale) gaps.add(id);
      if (view) views.set(id, view);
    }));

    const moves = await lookups.between(clock.id, [...asked, ...joined.map((theft) => theft.victimAccount)], since);
    ledger = buildLedger({
      thefts: joined.map((theft) => ({
        id: theft.id, ref: theft.transferRef, victimAccounts: ownIds.has(theft.id) ? [...victimAccounts, theft.victimAccount] : [theft.victimAccount],
      })),
      transfers: moves, stops, pins: pins.filter((pin) => joined.some((theft) => theft.id === pin.theftId)),
      balances: new Map([...views].flatMap(([id, view]) =>
        (view.complete && view.account?.balance != null ? [[id, view.account.balance]] : []))),
    });

    const reached = new Set(ledger.arrivals.filter((move) => joined.some((theft) => theft.id === move.theftId)).map((move) => move.account));
    const shops = [...views.keys()].filter((id) => !stops.has(id) && judge(id).findings.innocent.some((fact) => fact.strong));
    for (const id of shops) stops.add(id);
    const linked = all.filter((theft) => theft.credible && !joined.includes(theft) && theft.trail.some((id) => reached.has(id)));
    joined = [...joined, ...linked];
    const before = asked.size;
    for (const theft of linked) if (theft.to && theft.to !== 'CASH') asked.add(theft.to);
    for (const id of reached) if (asked.size < POLICY.maxTrailAccounts) asked.add(id);
    changed = shops.length > 0 || linked.length > 0 || asked.size > before;
  }

  /** @type {Picture['accounts']} */
  const accounts = new Map();
  for (const [id, { shares }] of ledger.accounts) {
    const mine = new Map([...shares].filter(([theftId]) => ownIds.has(theftId)));
    const view = views.get(id);
    if (mine.size && view) accounts.set(id, { view, shares: mine, ...judge(id) });
  }
  return { thefts: own, ledger, accounts, gaps: [...gaps] };

  /** @param {string} id */
  function judge(id) {
    const view = /** @type {import('./lookups.js').AccountView} */ (views.get(id));
    const arrivals = ledger.arrivals.filter((move) => move.account === id);
    const mine = arrivals.filter((move) => ownIds.has(move.theftId));
    const victimCustomers = new Set(own.map((theft) => theft.victimCustomer));
    const others = new Set(joined.filter((theft) => !victimCustomers.has(theft.victimCustomer)
      && theft.credible && arrivals.some((move) => move.theftId === theft.id)).map((theft) => theft.victimCustomer));
    /** Another stolen payment of the same victim, minutes away, to someone else. */
    const burst = own.filter((theft) => own.some((here) => here.to === id && theft.to !== id && here.victimAccount === theft.victimAccount
      && Math.abs(theft.at - here.at) <= POLICY.burstMinutes * 60000));
    const about = accountFindings({
      burstWithMule: burst.some((theft) => forwards(
        ledger.arrivals.filter((move) => move.account === theft.to), ledger.departures.filter((move) => move.account === theft.to))),
      account: view.account, history: view.history, arrivals, now: clock.now,
      departures: ledger.departures.filter((move) => move.account === id),
      victimAccounts: [...victimAccounts, ...own.map((theft) => theft.victimAccount)],
      stolenRefs: joined.map((theft) => theft.transferRef),
      dealtBefore: dealtBefore(view, mine), otherVictims: others.size, explained: explained.has(id),
    });
    // The theft that brought the most money here.
    const main = own.toSorted((a, b) => Number(sumFor(mine, b.id) - sumFor(mine, a.id)))[0];
    const senders = new Set(mine.map((move) => move.other).filter((other) => other && other !== main?.victimAccount));
    const victim = main && victims.get(main.victimAccount);
    const theft = main ? theftFindings({
      victim: victim?.account ?? null, victimHistory: victim?.history ?? [], now: clock.now, policeReport, burst: burst.length > 0,
      stolen: { ref: main.transferRef, at: main.at, amount: main.amount, to: main.to },
      senderForwards: [...senders].some((sender) => forwards(
        ledger.arrivals.filter((move) => move.account === sender), ledger.departures.filter((move) => move.account === sender))),
    }) : { signs: [], innocent: [], unknown: [] };
    const direct = own.some((item) => item.to === id);
    const findings = combine(about, theft, { signs: directLink({ account: about, direct, storyFits }), innocent: [], unknown: [] });
    return { findings, decision: decideFreeze(findings), arrivals: mine };
  }

  /**
   * A bank that is not connected says only whether the two dealt before. After tonight's first
   * payment that is always true, so only the first payment tells us anything.
   * @param {import('./lookups.js').AccountView} view @param {import('../cases/ledger.js').Move[]} mine
   */
  function dealtBefore(view, mine) {
    const first = own.filter((theft) => mine.some((move) => move.ref === theft.transferRef)).sort((a, b) => a.at - b.at)[0];
    if (!first) return null;
    const earlierTonight = view.history.some((t) => t.ref !== first.transferRef && t.at <= first.at
      && (t.from === first.victimAccount || t.to === first.victimAccount));
    return earlierTonight ? null : view.dealtBefore.get(first.transferRef) ?? null;
  }
}

/** @param {import('../cases/ledger.js').Move[]} moves @param {number} theftId */
const sumFor = (moves, theftId) => moves.filter((move) => move.theftId === theftId).reduce((sum, move) => sum + move.amount, 0n);
