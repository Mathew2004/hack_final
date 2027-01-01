import { and, eq } from 'drizzle-orm';
import { claimKind, matchDebits } from '../cases/claim.js';
import { judgeClaim } from '../cases/decide.js';
import { POLICY } from '../cases/policy.js';
import { taka } from '../cases/words.js';
import { inTransaction } from '../db/drizzle.js';
import { thefts } from '../db/schema.js';
import { open } from '../crypto.js';
import { ask, bankOfAccount } from './context.js';
import { record } from './journal.js';

const DAY = 24 * 3600 * 1000;

/**
 * Who is asking, and about which payment? (V3 §7A–B)
 * @typedef {{ state: 'CREDIBLE' | 'WAITING' | 'DUPLICATE' | 'DUPLICATE_BY_OTHER' }
 *   | { state: 'REJECTED', text: import('../cases/words.js').TextName, reason: string, unsure: boolean }} Claim
 *
 * @param {{ pool: import('pg').Pool, lookups: import('./lookups.js').Lookups, actions: import('./actions.js').Actions, dataKey: Buffer }} deps
 * @param {import('./context.js').Context} ctx
 * @returns {Promise<Claim>}
 */
export async function identify({ pool, lookups, actions, dataKey }, ctx) {
  const { theCase, clock } = ctx;
  const owned = new Set(ctx.messages.flatMap((message) => message.accounts));
  const answers = ctx.statements.map((row) => ({ info: row.info, kind: row.reading.kind }));
  const kind = claimKind(ctx.messages.map((message) => message.reading), answers);

  // The first ID of a message is the one it calls stolen. Another ID in it may be an honest payment.
  const refs = new Set([
    ...ctx.messages.flatMap((message) => message.reading.transfers.slice(0, 1)),
    ...ctx.statements.filter((row) => row.info !== 'SOURCE_OF_MONEY').flatMap((row) =>
      (row.info === 'TRANSACTION_ID' ? row.reading.transfers : row.reading.transfers.slice(0, 1))),
  ]);
  /** @type {import('../cases/ledger.js').Transfer[]} */
  const debits = [];
  let foreign = false;
  // Anyone may report a theft (CN-02 §2.2). But "it left MY account" is a false claim when the record
  // names somebody else.
  const said = [...ctx.statements, ...ctx.messages].map((row) => row.reading.victim).find((victim) => victim && victim !== 'UNKNOWN') ?? 'UNKNOWN';
  const forOther = said === 'OTHER';
  /** @type {string[]} */
  const doubts = [];
  for (const ref of refs) {
    const found = await lookups.transfer(clock, ref);
    if (!found) doubts.push('A transaction ID in the message is not in the bank records');
    else if (found.from && (owned.has(found.from) || (forOther && found.from !== 'CASH'))) debits.push(found);
    else foreign = true;
  }

  const told = [...ctx.messages, ...ctx.statements.filter((row) => row.info !== 'SOURCE_OF_MONEY')].map((row) => row.reading);
  /** @param {string[]} list */
  const whole = (list) => [...new Set(list)].filter((text) => /^\d+$/u.test(text)).map(BigInt);
  const lost = whole(told.flatMap((reading) => reading.lost ?? []));
  const amounts = [...new Set([...lost, ...whole(told.flatMap((reading) => (reading.lost?.length ? [] : reading.amounts.slice(0, 2))))])];
  // A wrong ID is a reason to doubt, not to guess. Without any, we ask before we guess.
  const guess = refs.size === 0 && !['NEW', 'PENDING'].includes(ctx.asked('TRANSACTION_ID')) && !['NEW', 'PENDING'].includes(ctx.asked('AMOUNT_AND_TIME'));
  const named = ctx.messages.flatMap((message) => message.reading.accounts).filter((id) => !owned.has(id));
  /** Payments of the last day on these accounts. @param {Iterable<string>} ids */
  const recent = async (ids) => (await Promise.all([...ids].map((id) => lookups.account(clock, id))))
    .flatMap((view) => view?.history ?? []).filter((t) => clock.now - t.at <= DAY);
  /** @param {Set<string>} from */
  const outgoing = async (from) => (await recent(from)).filter((t) => t.from && from.has(t.from) && !(t.to && from.has(t.to)));
  if (forOther && debits.length) {
    debits.push(...matchDebits({ amounts, lost, debits: await outgoing(new Set(debits.map((t) => String(t.from)))), now: clock.now, have: debits }));
  } else if (forOther) {
    // The account they name may be the victim's or the thief's. Money is stolen before it moves on, so
    // the first payment of this amount is the theft, whichever of the two it is.
    const first = (await recent(named)).filter((t) => amounts.includes(t.amount)).sort((a, b) => a.at - b.at)[0];
    if (first?.from && first.from !== 'CASH') debits.push(first);
    else if (named.length) foreign = true;
  } else if (!foreign || debits.length) {
    debits.push(...matchDebits({ amounts, lost, debits: await outgoing(owned), now: clock.now, have: debits, receivers: named, guess }));
    // They named someone else's account and never paid it: this is about another person's money.
    if (!debits.length && named.length && !ctx.messages.some((message) => message.reading.accounts.some((id) => owned.has(id)))) foreign = true;
  }
  const total = debits.reduce((sum, t) => sum + t.amount, 0n);
  if (debits.length && amounts.length && !amounts.includes(total)) {
    doubts.push(`The caller wrote ${taka(amounts[0])}, and the bank records show ${taka(total)}`);
  }

  const verdict = judgeClaim({ kind, debitVerified: debits.length > 0 });
  // The case belongs to the bank of the account that was robbed, whoever wrote.
  const robbed = debits[0]?.from && !owned.has(debits[0].from) ? debits[0].from : null;
  const owner = robbed ? (await lookups.account(clock, robbed))?.account?.customerId ?? `owner of ${robbed}` : theCase.customerId;
  if (robbed && theCase.banks[0] !== bankOfAccount(robbed)) {
    theCase.banks = [...new Set([bankOfAccount(robbed), ...theCase.banks])];
    await pool.query('update cases set banks = $2 where id = $1', [theCase.id, theCase.banks]);
  }
  const banks = [theCase.banks[0]];
  const duplicate = await inTransaction(pool, async (tx) => {
    let mine = 0;
    for (const debit of debits) {
      await tx.insert(thefts).values({
        runId: clock.id, caseId: theCase.id, transferRef: debit.ref, victimCustomer: owner,
        victimAccount: String(debit.from), amount: debit.amount, credible: verdict === 'CREDIBLE',
      }).onConflictDoNothing();
      const [row] = await tx.select({ caseId: thefts.caseId }).from(thefts)
        .where(and(eq(thefts.runId, clock.id), eq(thefts.transferRef, debit.ref)));
      if (row.caseId === theCase.id) mine += 1;
    }
    // Another case already handles every payment that this one is about.
    if (debits.length && !mine) return true;
    await tx.update(thefts).set({ credible: verdict === 'CREDIBLE' }).where(eq(thefts.caseId, theCase.id));
    if (debits.length) {
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'CLAIM', title: 'Find the payment in the bank records', banks, doubts,
        result: `${taka(total)} left ${robbed ? 'the account of the person they report for' : 'the caller\'s own account'}`, evidence: debits.map((t) => t.ref),
        reason: robbed ? 'Anyone may report a theft. The caller is not the owner, so they learn nothing about it' : 'The caller owns the account the money left', key: `debits:${debits.map((t) => t.ref).sort().join()}`,
      });
    }
    await record(tx, {
      runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'CLAIM', title: 'Is this a theft?', banks, key: `claim:${verdict}:${kind}`,
      result: { CREDIBLE: 'Credible', UNCLEAR: 'Not clear yet', NOT_THEFT: 'Not a theft' }[verdict],
      reason: `The caller describes: ${kind.toLowerCase().replaceAll('_', ' ')}. Only a claim, so the account signs still decide`,
      evidence: ctx.statements.filter((row) => row.info === 'HOW_IT_HAPPENED').map((row) => row.evidenceId),
    });
    return false;
  });
  if (duplicate) return { state: robbed ? 'DUPLICATE_BY_OTHER' : 'DUPLICATE' };
  if (verdict === 'CREDIBLE') {
    // Two banks need the caller's statement, and the story can still contradict the claim.
    await inTransaction(pool, (tx) => ask(tx, actions, ctx, 'HOW_IT_HAPPENED', 'Some banks need a statement, and the story may change the decision'));
    return { state: 'CREDIBLE' };
  }

  if (!debits.length && await reportedByOwner()) return { state: 'DUPLICATE_BY_OTHER' };
  if (!debits.length && foreign) {
    return {
      state: 'REJECTED', unsure: false, text: forOther ? 'RECEIVED' : 'NOT_FOUND',
      reason: forOther ? 'The report names no payment that the records can confirm' : 'The caller says it was their money, and the records say that it was not',
    };
  }
  if (verdict === 'NOT_THEFT' && ['SPAM', 'QUESTION'].includes(kind) === false) {
    // A fraud can look like a purchase to its victim. Ask once if the receiver looks wrong.
    if (kind === 'WITHDRAWN') {
      return { state: 'REJECTED', text: robbed ? 'RECEIVED' : 'WITHDRAWN', unsure: false, reason: 'The caller took the report back: nobody stole anything' };
    }
    const suspicious = debits.length > 0 && ctx.asked('HOW_IT_HAPPENED') === 'NEW' && await looksWrong(debits);
    if (!suspicious && ctx.asked('HOW_IT_HAPPENED') !== 'PENDING') {
      const dispute = kind === 'PURCHASE_DISPUTE';
      return {
        state: 'REJECTED', text: robbed ? 'RECEIVED' : dispute ? 'DISPUTE' : 'MISTAKE', unsure: false,
        reason: dispute ? 'A disagreement over goods is not a theft' : 'The caller sent it by mistake, and nobody tricked them',
      };
    }
  }
  await inTransaction(pool, async (tx) => {
    await ask(tx, actions, ctx, 'HOW_IT_HAPPENED', 'What happened is not clear');
    if (!debits.length) {
      await ask(tx, actions, ctx, 'TRANSACTION_ID', 'No payment in the records matches yet');
      await ask(tx, actions, ctx, 'AMOUNT_AND_TIME', 'No payment in the records matches yet');
    }
  });
  const questions = debits.length ? ['HOW_IT_HAPPENED'] : ['HOW_IT_HAPPENED', 'TRANSACTION_ID', 'AMOUNT_AND_TIME'];
  const waited = (clock.now - theCase.openedAt.getTime()) / 60000;
  const unanswered = questions.some((info) => ['NEW', 'PENDING'].includes(ctx.asked(info)) || (ctx.asked(info) === 'LATER' && waited < 25));
  if (unanswered && ctx.minutesLeft > 7) return { state: 'WAITING' };
  return debits.length
    ? { state: 'REJECTED', text: robbed ? 'RECEIVED' : 'UNCLEAR', unsure: true, reason: 'The payment is real, but nothing shows that it was a theft' }
    : { state: 'REJECTED', text: forOther ? 'RECEIVED' : 'NOT_FOUND', unsure: true, reason: 'We asked, and no payment from this caller matches the report' };

  /**
   * A relative often writes too (CN-02 §2.2). It is the same matter when the text names the owner of
   * an open report and gives its amount. The relative is never told that the report exists.
   */
  async function reportedByOwner() {
    const text = ctx.messages.map((message) => /** @type {{ text: string }} */ (open(dataKey, message.content)).text).join(' ').toLowerCase();
    const reports = await pool.query(`select m.content, sum(t.amount)::text as amount from thefts t join messages m on m.case_id = t.case_id and m.customer_id = t.victim_customer
      where t.run_id = $1 and t.credible and t.case_id <> $2 group by m.id, m.content`, [clock.id, theCase.id]);
    return reports.rows.some((row) => {
      const name = /** @type {{ name: string }} */ (open(dataKey, row.content)).name.toLowerCase().trim();
      return name.length > 3 && text.includes(name) && amounts.includes(BigInt(row.amount));
    });
  }

  /** A new account, as a cheap first look. @param {import('../cases/ledger.js').Transfer[]} list */
  async function looksWrong(list) {
    for (const { to } of list) {
      const view = to && to !== 'CASH' ? await lookups.account(clock, to) : null;
      if (view?.account && clock.now - view.account.opened < POLICY.newAccountDays * DAY) return true;
    }
    return false;
  }
}
