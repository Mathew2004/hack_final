import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { allowedAmount } from '../cases/decide.js';
import { MINUTES } from '../cases/policy.js';
import { CityError, DID_NOT_HAPPEN, MAY_HAVE_WORKED } from '../city/client.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { accounts, actions, allocations, bankRules, cases, holds, statements, thefts } from '../db/schema.js';
import { record, wakeCase } from './journal.js';
import { LIVE } from './picture.js';

/**
 * @typedef {typeof actions.$inferSelect} ActionRow
 * @typedef {typeof cases.$inferSelect} CaseRow
 * @typedef {import('./clock.js').RunClock} RunClock
 * @typedef {{ allocations: { theftId: number, amount: string }[], minutes: number | null }} FreezePlan
 * @typedef {import('../db/drizzle.js').Db} Db
 */

/** Requests that may still take effect. For a freeze, this is the reservation. */
export const OPEN = /** @type {('PLANNED' | 'SENT' | 'UNKNOWN' | 'ACCEPTED')[]} */ (['PLANNED', 'SENT', 'UNKNOWN', 'ACCEPTED']);
const MAX_SENDS = 4;
/** Ask again which requests arrived, if a lost one still shows no freeze after this long. */
const RECHECK_MINUTES = 7;
/** Money first. Actions of one case go one at a time, so a lost answer is easy to match. */
const ORDER = ['RELEASE_FREEZE', 'CONFIRM_FREEZE', 'REQUEST_FREEZE', 'ESCALATE', 'WATCH_ACCOUNT', 'ASK_CALLER', 'LIST_REQUESTS'];

const TITLES = /** @type {Record<string, string>} */ ({
  WATCH_ACCOUNT: 'Watch the account', ASK_CALLER: 'Ask the caller', REQUEST_FREEZE: 'Request a freeze',
  CONFIRM_FREEZE: 'Confirm the freeze', RELEASE_FREEZE: 'Release the freeze', ESCALATE: 'Ask the bank for approval',
  LIST_REQUESTS: 'Check which freeze requests arrived',
});

/** @param {any} request */
const subject = (request) => request.account_id ?? request.freeze_id ?? request.info ?? '';
/** @param {any} request */
const evidenceOf = (request) => /** @type {string[]} */ (request.evidence ?? []);

/**
 * Everything that changes the City goes through here (V3 §5): save the plan, send it once, and when
 * the answer is lost, find out what happened before the same request goes again with the same key.
 * @param {{ pool: import('pg').Pool, city: import('../city/client.js').CityClient, log: import('../log.js').Log }} deps
 */
export function createActions({ pool, city, log }) {
  const db = orm(pool);

  /**
   * Save one action with its reason. The same `opKey` is planned once only.
   * @param {Db} tx
   * @param {{
   *   theCase: CaseRow, at: number, type: string, request: Record<string, unknown>, opKey: string, reason: string,
   *   banks?: string[], doubts?: string[], plan?: FreezePlan, ruleVersion?: number
   * }} item
   */
  async function plan(tx, { theCase, at, type, request, opKey, reason, banks, doubts, plan: details, ruleVersion }) {
    const [row] = await tx.insert(actions).values({
      runId: theCase.runId, caseId: theCase.id, type, request, opKey, plan: details, ruleVersion,
    }).onConflictDoNothing({ target: [actions.runId, actions.opKey] }).returning();
    if (!row) return null;
    await record(tx, {
      runId: theCase.runId, caseId: theCase.id, at, kind: type, title: `${TITLES[type]} ${subject(request)}`.trim(),
      result: 'Planned', reason, evidence: evidenceOf(request), doubts,
      documents: request.basis ? [String(request.basis)] : [], banks: banks ?? [theCase.banks[0]],
    });
    return row;
  }

  /** Every freeze that locks or may lock money in this run. @param {Db} tx @param {number} runId */
  async function claims(tx, runId) {
    const live = await tx.select().from(holds).where(and(eq(holds.runId, runId), inArray(holds.status, LIVE)));
    const parts = live.length ? await tx.select().from(allocations).where(inArray(allocations.holdId, live.map((h) => h.id))) : [];
    const requests = await tx.select().from(actions).where(and(
      eq(actions.runId, runId), eq(actions.type, 'REQUEST_FREEZE'), inArray(actions.status, OPEN)));
    return { live, parts, requests };
  }

  /**
   * Reserve an amount and plan its freeze in one short transaction. The account and its thefts are
   * locked first, so two cases can never ask for the same taka.
   * @param {{
   *   theCase: CaseRow, clock: RunClock, account: string, bank: string, balance: bigint | null,
   *   earlierFreezes: { freeze_id: string, amount: number }[],
   *   parts: { theftId: number, safe: bigint, totals: import('../cases/ledger.js').Totals }[],
   *   choose: (amount: bigint) => { rule: import('../rules/rule.js').Rule, amount: bigint, evidence: string[] } | null,
   *   reason: string, doubts: string[], ruleVersion: number
   * }} input
   * @returns {Promise<ActionRow | null>}
   */
  const planFreeze = (input) => inTransaction(pool, async (tx) => {
    const { theCase, clock, account, bank, balance, parts, choose, reason, doubts, ruleVersion } = input;
    await tx.select({ id: accounts.accountId }).from(accounts)
      .where(and(eq(accounts.runId, clock.id), eq(accounts.accountId, account))).for('update');
    await tx.select({ id: thefts.id }).from(thefts).where(inArray(thefts.id, parts.map((part) => part.theftId)))
      .orderBy(asc(thefts.id)).for('update');
    const { live, parts: held, requests } = await claims(tx, clock.id);

    const ours = new Set(live.map((hold) => hold.freezeId));
    const here = requests.filter((action) => /** @type {any} */ (action.request).account_id === account);
    let locked = live.filter((hold) => hold.accountId === account).reduce((sum, hold) => sum + hold.amount, 0n)
      + input.earlierFreezes.filter((f) => !ours.has(f.freeze_id)).reduce((sum, f) => sum + BigInt(f.amount), 0n)
      + here.reduce((sum, action) => sum + BigInt(/** @type {any} */ (action.request).amount), 0n);
    /** @param {ActionRow[]} list @param {number} theftId */
    const reserved = (list, theftId) => list.flatMap((action) => /** @type {FreezePlan | null} */ (action.plan)?.allocations ?? [])
      .filter((part) => part.theftId === theftId).reduce((sum, part) => sum + BigInt(part.amount), 0n);

    const wanted = parts.map(({ theftId, safe, totals }) => {
      const amount = allowedAmount({
        safe: safe - reserved(here, theftId), loss: totals.loss, cash: totals.cash, returned: totals.returned,
        claimed: held.filter((part) => part.theftId === theftId).reduce((sum, part) => sum + part.amount, 0n) + reserved(requests, theftId),
        balance, lockedHere: locked,
      });
      locked += amount;
      return { theftId, amount };
    }).filter((part) => part.amount > 0n);
    const total = wanted.reduce((sum, part) => sum + part.amount, 0n);
    const choice = total > 0n ? choose(total) : null;
    if (!choice) return null;

    let left = choice.amount;
    const split = wanted.flatMap(({ theftId, amount }) => {
      const part = amount < left ? amount : left;
      left -= part;
      return part > 0n ? [{ theftId, amount: String(part) }] : [];
    });
    const before = await tx.$count(actions, and(eq(actions.caseId, theCase.id), eq(actions.type, 'REQUEST_FREEZE'),
      sql`${actions.request}->>'account_id' = ${account}`));
    return plan(tx, {
      theCase, at: clock.now, type: 'REQUEST_FREEZE', reason, doubts, ruleVersion,
      opKey: `freeze:${theCase.id}:${account}:${before}`, banks: [...new Set([theCase.banks[0], bank])],
      request: {
        account_id: account, amount: Number(choice.amount), basis: choice.rule.document, evidence: choice.evidence,
        ...(choice.rule.channel ? { channel: choice.rule.channel } : {}),
      },
      plan: { allocations: split, minutes: choice.rule.minutes },
    });
  });

  /** Send what is planned and due. @param {CaseRow} theCase @param {RunClock} clock */
  async function sendPlanned(theCase, clock) {
    if (!theCase.cityCaseId || clock.status !== 'RUNNING') return;
    const due = (await db.select().from(actions).where(and(
      eq(actions.caseId, theCase.id), eq(actions.status, 'PLANNED'), sql`coalesce(${actions.nextTryAt}, now()) <= now()`)))
      .sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || a.id - b.id);
    /** An unanswered request holds back others of its kind until we know. @type {Set<string>} */
    const lost = new Set((await db.select({ type: actions.type }).from(actions)
      .where(and(eq(actions.caseId, theCase.id), eq(actions.status, 'UNKNOWN')))).map((row) => row.type));
    for (const action of due) {
      if (lost.has(action.type)) continue;
      if (await send(theCase, clock, action) === 'UNKNOWN') lost.add(action.type);
    }
  }

  /** @param {CaseRow} theCase @param {RunClock} clock @param {ActionRow} action */
  async function send(theCase, clock, action) {
    const ready = await inTransaction(pool, async (tx) => {
      const [row] = await tx.select().from(actions).where(eq(actions.id, action.id)).for('update');
      if (row.status !== 'PLANNED') return false;
      // A rule that changed after the decision makes the plan stale (V3 §8).
      const bank = await bankOf(tx, row);
      if (row.ruleVersion !== null && bank && row.ruleVersion !== await ruleVersion(tx, row.runId, bank)) {
        await tx.update(actions).set({ status: 'CANCELLED' }).where(eq(actions.id, row.id));
        await note(tx, theCase, clock.now, row, 'Not sent', 'The bank changed its rule after this was planned');
        return false;
      }
      // Commit before the network call, so a crash leaves a trace.
      await tx.update(actions).set({ status: 'SENT', sentAt: sql`now()`, tries: row.tries + 1 }).where(eq(actions.id, row.id));
      return true;
    });
    if (!ready) return 'SKIPPED';

    try {
      const started = await city.startAction(clock.cityRunId, String(theCase.cityCaseId), { type: action.type, .../** @type {object} */ (action.request) },
        action.idempotencyKey, action.type.endsWith('FREEZE') ? 5 : 15);
      await db.update(actions).set({ status: 'ACCEPTED', cityActionId: started.action_id, readyAt: new Date(started.ready_at) })
        .where(and(eq(actions.id, action.id), inArray(actions.status, ['SENT', 'UNKNOWN'])));
      return 'ACCEPTED';
    } catch (error) {
      if (!(error instanceof CityError)) throw error;
      const { code } = error;
      const wait = sql`now() + make_interval(secs => ${Math.min(2 ** action.tries, 15)})`;
      return inTransaction(pool, async (tx) => {
        const row = eq(actions.id, action.id);
        if (DID_NOT_HAPPEN.includes(code)) {
          await tx.update(actions).set({ status: 'PLANNED', nextTryAt: wait }).where(row);
          await wakeCase(tx, theCase, Math.min(2 ** action.tries, 15));
          await note(tx, theCase, clock.now, action, `${code === 'SLOW_DOWN' ? 'Too many requests at once' : 'The bank is down'}. It did not happen, so we try again`, code);
          return 'PLANNED';
        }
        if (MAY_HAVE_WORKED.includes(code)) {
          await tx.update(actions).set({ status: 'UNKNOWN', nextTryAt: wait }).where(row);
          await wakeCase(tx, theCase, 2);
          await note(tx, theCase, clock.now, action, 'No answer. It may have worked, so we check before doing anything else', code);
          return 'UNKNOWN';
        }
        // A code of ours or of the City, never its message.
        await tx.update(actions).set({ status: 'REJECTED', result: { status: 'REJECTED', reason: code } }).where(row);
        await note(tx, theCase, clock.now, action, 'Refused', code);
        await wakeCase(tx, theCase);
        return 'REJECTED';
      });
    }
  }

  /**
   * Find out what happened to requests without an answer (V3 §5).
   * @param {CaseRow} theCase @param {RunClock} clock
   */
  async function settle(theCase, clock) {
    // Looks at one case never overlap, so a request still marked as sent was cut off by a crash.
    await db.update(actions).set({ status: 'UNKNOWN' }).where(and(eq(actions.caseId, theCase.id), eq(actions.status, 'SENT')));
    const open = await db.select().from(actions).where(and(eq(actions.caseId, theCase.id), inArray(actions.status, ['UNKNOWN', 'ACCEPTED'])));
    const lost = open.filter((action) => action.status === 'UNKNOWN').sort((a, b) => a.id - b.id);
    if (lost.length && theCase.cityCaseId) await findLost(theCase, clock, lost);

    // A result that should be here by now. The event may have been missed, so ask for it.
    for (const action of open) {
      if (action.status !== 'ACCEPTED' || !action.cityActionId || !action.readyAt || clock.now < action.readyAt.getTime() + 60000) continue;
      const found = await city.readAction(clock.cityRunId, action.cityActionId);
      if (found.result && action.type !== 'ASK_CALLER') await applyResult(action, found.result, Date.parse(found.ready_at));
    }
    for (const hold of await db.select().from(holds).where(and(eq(holds.caseId, theCase.id), eq(holds.status, 'STARTING')))) {
      const shown = await readFreeze(theCase.runId, hold.freezeId);
      if (shown && shown.status !== 'STARTING') await db.update(holds).set({ status: shown.status }).where(and(eq(holds.id, hold.id), eq(holds.status, 'STARTING')));
    }
  }

  /** @param {CaseRow} theCase @param {RunClock} clock @param {ActionRow[]} lost */
  async function findLost(theCase, clock, lost) {
    const run = await city.readRun(clock.cityRunId);
    const listed = run.cases.find((item) => item.case_id === theCase.cityCaseId)?.action_ids ?? [];
    const known = new Set((await db.select({ id: actions.cityActionId }).from(actions)
      .where(and(eq(actions.runId, clock.id), isNotNull(actions.cityActionId)))).map((row) => row.id));
    const strays = [];
    for (const id of listed.filter((item) => !known.has(item))) strays.push(await city.readAction(clock.cityRunId, id));

    for (const action of lost) {
      const at = strays.findIndex((stray) => stray.type === action.type);
      if (at >= 0) {
        const [stray] = strays.splice(at, 1);
        await inTransaction(pool, async (tx) => {
          await tx.update(actions).set({ status: 'ACCEPTED', cityActionId: stray.action_id, readyAt: new Date(stray.ready_at) })
            .where(and(eq(actions.id, action.id), eq(actions.status, 'UNKNOWN')));
          await note(tx, theCase, clock.now, action, 'Found it: the lost request did arrive', 'The City lists it in this case');
        });
      } else if (await mayResend(theCase, clock, action)) {
        await inTransaction(pool, async (tx) => {
          const last = action.tries >= MAX_SENDS;
          await tx.update(actions).set({ status: last ? 'REJECTED' : 'PLANNED', nextTryAt: null, ...(last ? { result: { status: 'REJECTED', reason: 'NO_ANSWER' } } : {}) })
            .where(and(eq(actions.id, action.id), eq(actions.status, 'UNKNOWN')));
          await note(tx, theCase, clock.now, action, last ? 'Given up after several tries' : 'It did not arrive, so the same request goes again with the same key', 'Not in the case\'s list');
        });
      }
    }
  }

  /**
   * May a lost request go again? A lost freeze is special: the City's case list does not show it, no
   * result ever comes, and at some banks a second request adds a second freeze. So look for the freeze
   * on the account first, then ask which requests arrived, and resend only what never did.
   * @param {CaseRow} theCase @param {RunClock} clock @param {ActionRow} action
   */
  async function mayResend(theCase, clock, action) {
    if (action.type !== 'REQUEST_FREEZE') return true;
    if (await adoptFreeze(clock, action)) return false;
    const checks = (await db.select().from(actions).where(and(eq(actions.caseId, theCase.id), sql`${actions.opKey} like ${`list:${action.id}:%`}`))).sort((a, b) => a.id - b.id);
    const last = checks.at(-1);
    if (!last || (last.status === 'DONE' && last.readyAt && clock.now - last.readyAt.getTime() > RECHECK_MINUTES * 60000)) {
      await inTransaction(pool, (tx) => plan(tx, {
        theCase, at: clock.now, type: 'LIST_REQUESTS', request: {}, opKey: `list:${action.id}:${checks.length}`, reason: 'A freeze request got no answer',
      }));
      return false;
    }
    if (last.status !== 'DONE') return last.status === 'REJECTED';
    const request = /** @type {{ account_id: string, amount: number }} */ (action.request);
    /** @param {{ account_id: string, amount: number }} item */
    const same = (item) => item.account_id === request.account_id && item.amount === request.amount;
    const requests = (/** @type {import('../city/events.js').ActionResult} */ (last.result).requests ?? []).filter(same);
    const answered = await db.select({ request: actions.request }).from(actions).where(and(
      eq(actions.caseId, theCase.id), eq(actions.type, 'REQUEST_FREEZE'), isNotNull(actions.cityActionId)));
    // No more of these arrived than we have answers for, so ours never did.
    if (requests.length <= answered.filter((row) => same(/** @type {any} */ (row.request))).length) return true;
    // The newest one is ours. Once the bank has decided, the list says how. This also finds a lost extension.
    const ours = requests[requests.length - 1];
    if (ours.status === 'REJECTED' || (ours.status === 'ACCEPTED' && ours.freeze_id)) await applyResult(action, ours, clock.now);
    return false;
  }

  /** The bank's own record shows a freeze that nobody told us about. @param {RunClock} clock @param {ActionRow} action */
  async function adoptFreeze(clock, action) {
    const request = /** @type {{ account_id: string, amount: number, basis: string }} */ (action.request);
    const account = await city.readAccount(clock.cityRunId, request.account_id);
    const known = new Set((await db.select({ id: holds.freezeId }).from(holds).where(eq(holds.runId, clock.id))).map((row) => row.id));
    const found = (account.view === 'FULL' ? account.freezes : account.own_freezes).find((freeze) => !known.has(freeze.freeze_id)
      && freeze.amount === request.amount && freeze.basis === request.basis && LIVE.includes(/** @type {any} */ (freeze.status)));
    return Boolean(found) && applyResult(action, { status: 'ACCEPTED', freeze_id: /** @type {any} */ (found).freeze_id, kind: /** @type {any} */ (found).kind }, clock.now);
  }

  /**
   * Apply a result once. Returns false when it was applied before.
   * @param {ActionRow} action @param {import('../city/events.js').ActionResult} result @param {number} at
   * @param {{ content: Buffer, reading: object, messageId: number | null, fileIds: string[] }} [statement] the answer to a question
   */
  async function applyResult(action, result, at, statement) {
    const freezeId = result.freeze_id ?? /** @type {any} */ (action.request).freeze_id;
    // The bank's own record says what it froze, not our request (V3 §5).
    const shown = freezeId && action.type.endsWith('FREEZE') ? await readFreeze(action.runId, freezeId) : null;
    return inTransaction(pool, async (tx) => {
      const [row] = await tx.select().from(actions).where(eq(actions.id, action.id)).for('update');
      if (!OPEN.includes(/** @type {any} */ (row.status))) return false;
      const [theCase] = await tx.select().from(cases).where(eq(cases.id, Number(row.caseId)));
      const refused = ['REJECTED', 'REFUSED'].includes(String(result.status));
      const { text: _text, attachments: _files, ...kept } = result;
      await tx.update(actions).set({ status: refused ? 'REJECTED' : 'DONE', result: kept }).where(eq(actions.id, row.id));

      let outcome = refused ? 'Rejected' : 'Done';
      if (row.type === 'ASK_CALLER') {
        outcome = { AVAILABLE: 'Answered', LATER: 'The caller will send it later', NONE: 'The caller does not have it' }[String(result.status)] ?? 'Done';
        if (statement && result.evidence_id) await saveStatement(tx, row, result.evidence_id, statement, at);
      }
      if (row.type === 'REQUEST_FREEZE' && !refused && freezeId) {
        const hold = await saveHold(tx, row, { ...result, freeze_id: freezeId }, shown, at);
        outcome = `${hold.permanent ? 'Permanent' : 'Temporary'} freeze of ${hold.amount} Tk${result.renewed ? ', extended' : ''}`;
      }
      if (row.type === 'CONFIRM_FREEZE' || row.type === 'RELEASE_FREEZE') {
        const release = row.type === 'RELEASE_FREEZE';
        const status = shown?.status ?? (refused ? undefined : release ? 'RELEASED' : 'ACTIVE');
        const [hold] = await tx.update(holds).set({
          ...(status ? { status } : {}),
          ...(refused || release ? {} : { permanent: true, expiresAt: null, basis: String(/** @type {any} */ (row.request).basis) }),
        }).where(and(eq(holds.runId, row.runId), eq(holds.freezeId, freezeId))).returning();
        if (!refused) outcome = release ? 'Released' : 'The freeze is now permanent';
        // Another case may have asked for this freeze. It has to look again.
        if (hold?.caseId && hold.caseId !== row.caseId) await wakeCase(tx, { id: hold.caseId, runId: row.runId });
      }
      await note(tx, theCase, at, row, outcome, result.reason, result.evidence_id ? [result.evidence_id] : undefined);
      await wakeCase(tx, { id: theCase.id, runId: row.runId });
      return true;
    });
  }

  /** @param {number} runId @param {string} freezeId */
  async function readFreeze(runId, freezeId) {
    const { rows } = await db.execute(sql`select city_run_id from runs where id = ${runId}`);
    try {
      return await city.readFreeze(String(rows[0].city_run_id), freezeId);
    } catch (error) {
      if (error instanceof CityError) log({ event: 'job_retry', code: error.code });
      return null;
    }
  }

  /**
   * One hold for each freeze ID. An extended freeze is not new money, so it only fills what is not
   * given to a theft yet.
   * @param {Db} tx @param {ActionRow} row @param {import('../city/events.js').ActionResult & { freeze_id: string }} result
   * @param {import('zod').infer<typeof import('../city/records.js').freeze> | null} shown @param {number} at
   */
  async function saveHold(tx, row, result, shown, at) {
    const request = /** @type {{ account_id: string, amount: number, basis: string }} */ (row.request);
    const details = /** @type {FreezePlan} */ (row.plan ?? { allocations: [], minutes: null });
    const permanent = (shown?.kind ?? result.kind) === 'PERMANENT';
    const values = {
      amount: BigInt(shown?.amount ?? request.amount), permanent, status: shown?.status ?? /** @type {const} */ ('ACTIVE'),
      basis: shown?.basis ?? request.basis,
      expiresAt: permanent || details.minutes === null ? null : new Date(at + Math.floor(details.minutes * MINUTES.temporaryShare) * 60000),
    };
    const [hold] = await tx.insert(holds).values({
      runId: row.runId, freezeId: result.freeze_id, caseId: row.caseId, accountId: request.account_id, acceptedAt: new Date(at), ...values,
    }).onConflictDoUpdate({ target: [holds.runId, holds.freezeId], set: values }).returning();

    const given = await tx.select().from(allocations).where(eq(allocations.holdId, hold.id)).for('update');
    let room = hold.amount - given.reduce((sum, part) => sum + part.amount, 0n);
    for (const part of details.allocations) {
      const amount = BigInt(part.amount) < room ? BigInt(part.amount) : room;
      if (amount <= 0n) continue;
      room -= amount;
      await tx.insert(allocations).values({ holdId: hold.id, theftId: part.theftId, amount }).onConflictDoUpdate({
        target: [allocations.holdId, allocations.theftId], set: { amount: sql`${allocations.amount} + excluded.amount` },
      });
    }
    return hold;
  }

  return { plan, planFreeze, sendPlanned, settle, applyResult, ruleVersion };
}
/** @typedef {ReturnType<typeof createActions>} Actions */

/**
 * @param {Db} tx @param {{ runId: number, caseId: number | null, request: unknown }} action @param {string} evidenceId
 * @param {{ content: Buffer, reading: object, messageId: number | null, fileIds: string[] }} statement @param {number} at
 */
export async function saveStatement(tx, action, evidenceId, statement, at) {
  await tx.insert(statements).values({
    runId: action.runId, caseId: Number(action.caseId), evidenceId, cityAt: new Date(at),
    info: String(/** @type {any} */ (action.request).info), ...statement,
  }).onConflictDoNothing();
}

/** @param {Db} tx @param {ActionRow} action */
async function bankOf(tx, action) {
  const request = /** @type {{ account_id?: string, freeze_id?: string }} */ (action.request);
  let account = request.account_id;
  if (!account && request.freeze_id) {
    const [hold] = await tx.select({ id: holds.accountId }).from(holds)
      .where(and(eq(holds.runId, action.runId), eq(holds.freezeId, request.freeze_id)));
    account = hold?.id;
  }
  if (!account) return null;
  const [row] = await tx.select({ bank: accounts.bank }).from(accounts)
    .where(and(eq(accounts.runId, action.runId), eq(accounts.accountId, account)));
  return row?.bank ?? null;
}

/** Zero until the bank changes a rule in this run. @param {Db} tx @param {number} runId @param {string} bank */
async function ruleVersion(tx, runId, bank) {
  const [row] = await tx.select({ version: bankRules.version }).from(bankRules)
    .where(and(eq(bankRules.runId, runId), eq(bankRules.bank, bank))).for('share');
  return row?.version ?? 0;
}

/**
 * What happened to an action, as a new step. Old steps are never edited.
 * @param {Db} tx @param {CaseRow} theCase @param {number} at @param {ActionRow} action
 * @param {string} result @param {string} [reason] @param {string[]} [evidence]
 */
async function note(tx, theCase, at, action, result, reason, evidence) {
  const bank = await bankOf(tx, action);
  const request = /** @type {any} */ (action.request);
  await record(tx, {
    runId: action.runId, caseId: theCase.id, at, kind: action.type, title: `${TITLES[action.type]} ${subject(request)}`.trim(),
    result, reason, evidence: evidence ?? evidenceOf(request), documents: request.basis ? [String(request.basis)] : [],
    banks: [...new Set([theCase.banks[0], ...(bank ? [bank] : [])])],
  });
}
