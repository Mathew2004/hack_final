import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { CityError, DID_NOT_HAPPEN, MAY_HAVE_WORKED } from '../city/client.js';
import { orm } from '../db/drizzle.js';
import { accounts, transfers } from '../db/schema.js';

// Less than one City minute at judging speed, so one look reads each account once.
const FRESH_MS = 4000;
const PAGE = 200;
const MAX_PAGES = 5;
const DAY = 24 * 3600 * 1000;

/**
 * @typedef {import('../cases/ledger.js').Transfer} Transfer
 * @typedef {import('../cases/signs.js').Account} Account
 * @typedef {{
 *   account: Account | null, owner: string | null, freezes: import('zod').infer<typeof import('../city/records.js').freeze>[],
 *   history: Transfer[], dealtBefore: Map<string, boolean>, complete: boolean, stale: boolean
 * }} AccountView `complete`: every transfer since the time we asked for is here
 */

/** @param {import('../city/records.js').AccountRecord} record @returns {Account} */
const toAccount = (record) => ({
  id: record.account_id, bank: record.bank, full: record.view === 'FULL', type: record.type.toUpperCase(),
  opened: Date.parse(record.opened), monthly: record.monthly,
  customerId: record.view === 'FULL' ? record.customer_id : null,
  simChanged: record.view === 'FULL' && record.sim_changed ? Date.parse(record.sim_changed) || null : null,
  balance: record.view === 'FULL' ? BigInt(record.balance) : null,
});

/**
 * Bank records, read from the City and kept for the audit. When a bank is down, the last saved
 * record is used and marked as stale, so one bank never stops a case.
 * @param {{ pool: import('pg').Pool, city: import('../city/client.js').CityClient }} deps
 */
export function createLookups({ pool, city }) {
  const db = orm(pool);
  /** @type {Map<string, { at: number, view: Promise<AccountView> }>} */
  const recent = new Map();

  /** @param {unknown} error */
  const unavailable = (error) => error instanceof CityError
    && [...DID_NOT_HAPPEN, ...MAY_HAVE_WORKED].includes(error.code);

  /** @param {number} runId @param {(typeof transfers.$inferInsert)[]} rows */
  const save = async (runId, rows) => {
    if (!rows.length) return;
    await db.insert(transfers).values(rows.map((row) => ({ ...row, runId }))).onConflictDoUpdate({
      // A limited view hides the other account. Fill it in once another lookup shows it.
      target: [transfers.runId, transfers.ref],
      set: {
        fromAccount: sql`coalesce(${transfers.fromAccount}, excluded.from_account)`,
        toAccount: sql`coalesce(${transfers.toAccount}, excluded.to_account)`,
      },
    });
  };

  /** @param {{ id: number, cityRunId: string }} run @param {string} ref @returns {Promise<(Transfer & { fromBank: string, toBank: string }) | null>} */
  async function transfer(run, ref) {
    const [saved] = await db.select().from(transfers).where(and(eq(transfers.runId, run.id), eq(transfers.ref, ref)));
    if (saved?.fromAccount && saved.toAccount) return { ...saved, at: saved.at.getTime(), from: saved.fromAccount, to: saved.toAccount };
    let found;
    try {
      found = await city.readTransfer(run.cityRunId, ref);
    } catch (error) {
      if (error instanceof CityError && error.code === 'TRANSFER_NOT_FOUND') return null;
      throw error;
    }
    await save(run.id, [{
      runId: run.id, ref: found.ref, at: new Date(found.at), amount: BigInt(found.amount),
      fromAccount: found.from_account, toAccount: found.to_account, fromBank: found.from_bank, toBank: found.to_bank,
    }]);
    return {
      ref: found.ref, at: Date.parse(found.at), amount: BigInt(found.amount),
      from: found.from_account, to: found.to_account, fromBank: found.from_bank, toBank: found.to_bank,
    };
  }

  /** @param {{ id: number, cityRunId: string }} run @param {string} accountId @param {number} since @returns {Promise<AccountView>} */
  async function read(run, accountId, since) {
    const record = await city.readAccount(run.cityRunId, accountId);
    const list = await city.readAccountTransfers(run.cityRunId, accountId);
    // Go back further only when a busy account fills the page with transfers after the theft.
    for (let page = 1; list.length === PAGE * page && page < MAX_PAGES && Date.parse(list[list.length - 1].at) > since; page += 1) {
      const older = await city.readAccountTransfers(run.cityRunId, accountId, list[list.length - 1].at);
      const have = new Set(list.map((item) => item.ref));
      const fresh = older.filter((item) => !have.has(item.ref));
      if (!fresh.length) break;
      list.push(...fresh);
    }
    const complete = list.length < PAGE || Date.parse(list[list.length - 1].at) <= since;

    /** @type {(typeof transfers.$inferInsert)[]} */
    const rows = list.map((item) => {
      const other = item.other ?? (item.other_bank === 'CASH' ? 'CASH' : null);
      const inward = item.dir === 'IN';
      return {
        runId: run.id, ref: item.ref, at: new Date(item.at), amount: BigInt(item.amount),
        fromAccount: inward ? other : accountId, toAccount: inward ? accountId : other,
        fromBank: inward ? item.other_bank : record.bank, toBank: inward ? record.bank : item.other_bank,
      };
    });
    await save(run.id, rows);
    // A bank that is not connected hides the other account, but one transfer shows both sides.
    const hidden = rows.filter((row) => !row.fromAccount || !row.toAccount);
    await Promise.all(hidden.map(async (row) => {
      const whole = await transfer(run, row.ref).catch(() => null);
      if (whole) Object.assign(row, { fromAccount: whole.from, toAccount: whole.to });
    }));

    const freezes = record.view === 'FULL' ? record.freezes : record.own_freezes;
    await db.insert(accounts).values({ runId: run.id, accountId, bank: record.bank, record })
      .onConflictDoUpdate({ target: [accounts.runId, accounts.accountId], set: { record, readAt: sql`now()` } });
    return {
      account: toAccount(record), owner: record.view === 'FULL' ? record.owner : null, freezes, complete, stale: false,
      dealtBefore: new Map(list.flatMap((item) => (item.dealt_before === undefined ? [] : [[item.ref, item.dealt_before]]))),
      history: rows.map((row) => ({
        ref: row.ref, at: row.at.getTime(), amount: row.amount, from: row.fromAccount ?? null, to: row.toAccount ?? null,
      })),
    };
  }

  /** What we saved earlier. @param {{ id: number }} run @param {string} accountId @returns {Promise<AccountView>} */
  async function saved(run, accountId) {
    const [row] = await db.select().from(accounts).where(and(eq(accounts.runId, run.id), eq(accounts.accountId, accountId)));
    const record = /** @type {import('../city/records.js').AccountRecord | undefined} */ (row?.record);
    return {
      account: record ? toAccount(record) : null, owner: record?.view === 'FULL' ? record.owner : null,
      freezes: record ? (record.view === 'FULL' ? record.freezes : record.own_freezes) : [],
      history: await between(run.id, [accountId], 0), dealtBefore: new Map(), complete: false, stale: true,
    };
  }

  /** @param {number} runId @param {string[]} names @param {number} since @returns {Promise<Transfer[]>} */
  async function between(runId, names, since) {
    if (!names.length) return [];
    const rows = await db.select().from(transfers).where(and(
      eq(transfers.runId, runId), sql`${transfers.at} >= ${new Date(since).toISOString()}`,
      or(inArray(transfers.fromAccount, names), inArray(transfers.toAccount, names)),
    ));
    return rows.map((row) => ({ ref: row.ref, at: row.at.getTime(), amount: row.amount, from: row.fromAccount, to: row.toAccount }));
  }

  return {
    transfer,
    between,
    /**
     * An account with its transfers, or null when the City has no such account.
     * @param {{ id: number, cityRunId: string }} run @param {string} accountId @param {number} [since]
     * @returns {Promise<AccountView | null>}
     */
    async account(run, accountId, since = Date.now() - DAY) {
      const key = `${run.id}|${accountId}`;
      const cached = recent.get(key);
      if (cached && performance.now() - cached.at < FRESH_MS) return cached.view;
      for (const [name, item] of recent) if (performance.now() - item.at >= FRESH_MS) recent.delete(name);
      const view = read(run, accountId, since).catch(async (error) => {
        recent.delete(key);
        if (unavailable(error)) return saved(run, accountId);
        throw error;
      });
      recent.set(key, { at: performance.now(), view });
      try {
        return await view;
      } catch (error) {
        if (error instanceof CityError && error.code === 'ACCOUNT_NOT_FOUND') return null;
        throw error;
      }
    },
    /** Something happened on this account, so read it again. @param {number} runId @param {string} accountId */
    forget: (runId, accountId) => void recent.delete(`${runId}|${accountId}`),
  };
}
/** @typedef {ReturnType<typeof createLookups>} Lookups */
