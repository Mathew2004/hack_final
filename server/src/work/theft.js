import { eq } from 'drizzle-orm';
import { mayFreezeBeforeStory, theftOutcome } from '../cases/decide.js';
import { MINUTES, POLICY } from '../cases/policy.js';
import { claimContradicted } from '../cases/signs.js';
import { taka, theftMessage, words } from '../cases/words.js';
import { inTransaction } from '../db/drizzle.js';
import { allocations, cases, thefts } from '../db/schema.js';
import { checkProof, chooseFreezeRule, chooseRule } from '../rules/rule.js';
import { OPEN } from './actions.js';
import { ask, bankOfAccount } from './context.js';
import { identify } from './identify.js';
import { record } from './journal.js';
import { buildPicture, LIVE } from './picture.js';

const MINUTE = 60000;
const MAX_TRIES = 3;
/** Separate requests for one account in one look. */
const MAX_PARTS = 8;
/** A new request with the same facts would be refused again. */
const FINAL_REASONS = ['DUPLICATE_REQUEST', 'BASIS_INVALID', 'OVER_LIMIT', 'POLICE_REPORT_REQUIRED', 'EVIDENCE_MISSING'];

/**
 * @typedef {import('./context.js').Context} Context
 * @typedef {import('./context.js').Look} Look
 * @typedef {import('./picture.js').Judged} Judged
 * @typedef {import('./picture.js').Picture} Picture
 * @typedef {{ pool: import('pg').Pool, lookups: import('./lookups.js').Lookups, actions: import('./actions.js').Actions, dataKey: Buffer }} Deps
 */

/**
 * One look at a theft case: verify, trace, judge each account, act, and close when nothing is left.
 * It is safe to repeat at any time, because every action is planned once.
 * @param {Deps} deps @param {Context} ctx @returns {Promise<Look>}
 */
export async function lookAtTheft(deps, ctx) {
  const { pool } = deps;
  const { theCase, clock } = ctx;
  const claim = await identify(deps, ctx);
  if (claim.state === 'DUPLICATE' || claim.state === 'DUPLICATE_BY_OTHER') {
    // Someone who is not the owner may only hear that the report was received (CN-02 §2.3).
    return { close: {
      outcome: 'DUPLICATE', message: words(claim.state === 'DUPLICATE' ? 'DUPLICATE' : 'RECEIVED', ctx.language), unsure: false, evidence: [],
      report: 'Another case of this run already handles the same verified payment.', reason: 'Another case handles the same payment',
    } };
  }
  if (claim.state === 'REJECTED') {
    // A freeze can start before the story is known. If the story ends the claim, undo it first.
    const left = await unwind(claim.reason);
    if (left === 'WAITING' && ctx.minutesLeft > 1) return { nextMinutes: 1 };
    return { close: {
      outcome: 'REJECTED', message: words(claim.text, ctx.language), unsure: claim.unsure, evidence: ctx.statements.map((row) => row.evidenceId),
      report: [`${claim.reason}.`, ctx.holds.length ? 'The freeze made before this was known:' : 'No freeze was made.',
        ...ctx.holds.map((hold) => `${hold.freezeId} on ${hold.accountId}, ${taka(hold.amount)}: ${hold.status.toLowerCase()}.`)].join(' '),
      reason: claim.reason,
    } };
  }
  if (claim.state === 'WAITING') return { nextMinutes: 2 };

  const victims = new Set((await pool.query('select victim_customer as id from thefts where case_id = $1', [theCase.id])).rows.map((row) => row.id));
  const victimAccounts = ctx.messages.filter((message) => victims.has(message.customerId)).flatMap((message) => message.accounts);
  /** Nobody who wrote owns the account, so nobody may hear the result. */
  const outsider = !ctx.messages.some((message) => victims.has(message.customerId));
  const picture = await buildPicture(deps, { clock, caseId: theCase.id, victimAccounts, policeReport: ctx.policeReport, storyFits: ctx.storyFits });
  await saveDecisions(pool, ctx, picture);

  const receivers = picture.thefts.map((theft) => picture.accounts.get(String(theft.to))?.findings);
  // Everyone mixes up numbers a little. Twice or half the amount is another claim.
  const total = picture.thefts.reduce((sum, theft) => sum + theft.amount, 0n);
  const claimed = claimedAmounts(ctx);
  const wrongAmount = ctx.policeConflict || (claimed.length > 0 && claimed.every((amount) => amount >= total * 2n || amount * 2n <= total));
  if (receivers.every((found) => found !== undefined) && claimContradicted(receivers, wrongAmount) && !ctx.holds.length && !['NEW', 'PENDING'].includes(ctx.asked('HOW_IT_HAPPENED'))) {
    await inTransaction(pool, (tx) => tx.update(thefts).set({ credible: false }).where(eq(thefts.caseId, theCase.id)));
    const known = claimContradicted(receivers);
    const reason = known ? 'The caller paid the same account before tonight, and nothing in the records is wrong with it'
      : 'The amount in the report is not the amount in the bank record, and the receiver is a long-running business';
    return { close: {
      outcome: 'REJECTED', message: words(outsider ? 'RECEIVED' : known ? 'KNOWN_RECEIVER' : 'MISMATCH', ctx.language), unsure: true, reason, report: `No freeze was requested. ${reason}.`,
      evidence: [...picture.thefts.map((theft) => theft.transferRef), ...ctx.statements.map((row) => row.evidenceId)],
    } };
  }

  const proofs = readProofs(ctx);
  const stolen = new Set(picture.thefts.map((theft) => theft.transferRef));
  /** Accounts where we could still act, so the case must stay open. @type {string[]} */
  const waiting = [];
  /** @type {Map<string, string>} */
  const blocked = new Map();
  for (const [id, judged] of picture.accounts) {
    await watch(id, judged);
    const answer = await freeze(id, judged);
    if (answer === 'WAITING') waiting.push(id);
    else if (answer) blocked.set(id, answer);
  }
  const reviews = [];
  for (const hold of ctx.holds.filter((row) => LIVE.includes(/** @type {any} */ (row.status)))) reviews.push(await review(hold));

  const summary = await saveSummary(pool, ctx, picture, blocked);
  const undecided = reviews.includes('WAITING') || waiting.length > 0;
  // Something planned in this look is sent right after it, so look again before closing.
  const settled = !undecided && !reviews.includes('ACTED') && !ctx.busy() && !(await hasPlanned(pool, theCase.id)) && quiet(picture, ctx);
  // A last confirmation may still arrive before the end, and it changes the outcome.
  const arriving = ctx.actions.some((row) => row.status === 'ACCEPTED' && row.type.endsWith('_FREEZE') && row.readyAt && clock.endsAt - row.readyAt.getTime() >= 0.7 * MINUTE)
    || await hasPlanned(pool, theCase.id, 'CONFIRM_FREEZE');
  if (settled || ctx.minutesLeft <= (arriving ? 0.6 : MINUTES.spare + 1)) {
    const ending = closing(ctx, picture, summary, blocked);
    return { close: outsider ? { ...ending, message: words('RECEIVED', ctx.language) } : ending };
  }
  return { nextMinutes: picture.gaps.length || ctx.minutesLeft < 4 ? 0.5 : nextLook(ctx, picture) };

  /**
   * The claim turned out not to be a theft, so end every freeze that this case made.
   * @param {string} reason @returns {Promise<'WAITING' | 'DONE'>}
   */
  async function unwind(reason) {
    const requests = ctx.actions.filter((row) => row.type === 'REQUEST_FREEZE');
    await pool.query(`update actions set status = 'CANCELLED' where case_id = $1 and type in ('REQUEST_FREEZE', 'CONFIRM_FREEZE', 'ESCALATE') and status = 'PLANNED'`, [theCase.id]);
    let waiting = requests.some((row) => ['SENT', 'UNKNOWN', 'ACCEPTED'].includes(row.status));
    for (const hold of ctx.holds.filter((row) => LIVE.includes(/** @type {any} */ (row.status)))) {
      const bank = bankOfAccount(hold.accountId);
      const proof = requests.filter((row) => /** @type {any} */ (row.request).account_id === hold.accountId)
        .flatMap((row) => /** @type {{ evidence: string[] }} */ (row.request).evidence).filter((id) => id.startsWith('TX-'));
      if (await release(hold, bank, { TRACE: [...new Set(proof)], ACCOUNT_CHECK: [hold.accountId] }, reason) === 'ACTED') waiting = true;
    }
    return waiting ? 'WAITING' : 'DONE';
  }

  /**
   * Ask the bank to end a freeze. Some banks need the owner's own statement, and then only the owner can ask.
   * @param {typeof ctx.holds[number]} hold @param {string} bank @param {import('../rules/rule.js').Available} available @param {string} reason
   * @returns {Promise<'ACTED' | 'KEEP'>}
   */
  async function release(hold, bank, available, reason) {
    const tries = ctx.actions.filter((row) => row.type === 'RELEASE_FREEZE' && /** @type {any} */ (row.request).freeze_id === hold.freezeId);
    if (tries.some((row) => OPEN.includes(/** @type {any} */ (row.status)))) return 'ACTED';
    const rule = chooseRule({ rules: ctx.rules(bank, 'RELEASE'), amount: hold.amount, available: { ...available, STATEMENT: undefined } });
    if (rule && !rule.missing.length && tries.length < MAX_TRIES && ctx.minutesLeft >= MINUTES.release) {
      await act(hold, bank, 'RELEASE_FREEZE', `release:${hold.freezeId}:${theCase.id}:${tries.length}`, { reason, evidence: rule.evidence }, reason);
      return 'ACTED';
    }
    await inTransaction(pool, (tx) => record(tx, {
      runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'DECISION', key: `end:${hold.freezeId}`, banks: [...new Set([theCase.banks[0], bank])],
      title: `The freeze ${hold.freezeId} should end`, reason,
      result: hold.expiresAt ? 'Not confirmed, so it ends by itself' : 'The bank needs the owner\'s own statement, so the owner has to ask',
    }));
    return 'KEEP';
  }

  /** Hear about the next payment as it happens. @param {string} id @param {Judged} judged */
  async function watch(id, judged) {
    const free = [...judged.shares.values()].some((share) => share.tracked >= POLICY.smallestFreeze || share.low > 0n);
    if (!free || judged.findings.innocent.some((fact) => fact.strong) || ctx.minutesLeft < 6) return;
    const before = ctx.actions.filter((row) => row.type === 'WATCH_ACCOUNT' && /** @type {any} */ (row.request).account_id === id);
    const active = before.some((row) => OPEN.includes(/** @type {any} */ (row.status)) || row.status === 'REJECTED'
      || Date.parse(/** @type {any} */ (row.result)?.ends_at ?? 0) > clock.now + MINUTE);
    if (active) return;
    await inTransaction(pool, (tx) => deps.actions.plan(tx, {
      theCase, at: clock.now, type: 'WATCH_ACCOUNT', opKey: `watch:${theCase.id}:${id}:${before.length}`,
      request: { account_id: id, minutes: MINUTES.watchFor }, reason: 'Traced money is here and can still move',
      banks: [...new Set([theCase.banks[0], bankOfAccount(id)])],
    }));
  }

  /**
   * @param {string} id @param {Judged} judged
   * @returns {Promise<'WAITING' | string | null>} why nothing more can be frozen here, or null when there is nothing to do
   */
  async function freeze(id, judged) {
    const { verdict, reason } = judged.decision;
    const safe = [...judged.shares].reduce((sum, [, share]) => sum + share.safe, 0n);
    if (![...judged.shares.values()].some((share) => share.tracked > 0n)) return null;
    if (verdict === 'NONE') return reason;
    if (verdict === 'WAIT') {
      await inTransaction(pool, (tx) => ask(tx, deps.actions, ctx, 'POLICE_REPORT', 'One sign is not enough, and a report may be the second'));
      return ctx.coming('POLICE_REPORT') && ctx.minutesLeft > 12 ? 'WAITING' : reason;
    }
    if (safe === 0n) return 'Payments in the same minute leave it open which money is here';
    const surely = [...judged.shares].reduce((sum, [, share]) => sum + share.low, 0n);
    if (safe < POLICY.smallestFreeze && surely === 0n) return 'A small everyday payment, which may not be stolen money at all';

    const bank = judged.view.account?.bank ?? bankOfAccount(id);
    const short = verdict === 'HOLD';
    const tries = ctx.actions.filter((row) => row.type === 'REQUEST_FREEZE' && /** @type {any} */ (row.request).account_id === id);
    if (tries.some((row) => OPEN.includes(/** @type {any} */ (row.status)))) return 'WAITING';
    // A changed rule gives every request a new start. What failed under the old one no longer counts.
    const refused = tries.filter((row) => row.status === 'REJECTED' && row.ruleVersion === ctx.ruleVersion(bank));
    const last = /** @type {any} */ (refused.at(-1)?.result)?.reason;
    if (refused.length >= MAX_TRIES || (last && FINAL_REASONS.includes(last))) return `The bank refused the request: ${last}`;

    const available = proofs(id, judged);
    const coming = /** @type {import('../rules/rule.js').Proof[]} */ ([
      ...(ctx.coming('HOW_IT_HAPPENED') ? ['STATEMENT'] : []), ...(ctx.coming('POLICE_REPORT') ? ['POLICE_REPORT'] : []),
      ...(approvals(id).some((row) => row.status === 'REJECTED') || ctx.minutesLeft < MINUTES.approve + MINUTES.freeze + MINUTES.spare ? [] : ['APPROVAL']),
    ]);
    // A freeze that lapsed may be asked for again. One that still holds may only be added to.
    const accepted = ctx.holds.some((hold) => hold.accountId === id && hold.status !== 'LAPSED');
    /** @param {bigint} amount */
    const choose = (amount) => {
      const rules = ctx.rules(bank, 'FREEZE').filter((rule) => (!accepted || rule.repeat === 'ADDS') && ctx.minutesLeft >= pathMinutes(rule));
      return chooseFreezeRule({ rules, releaseRules: ctx.rules(bank, 'RELEASE'), amount, available, short, coming });
    };
    const preview = choose(safe);
    if ('refused' in preview) return accepted ? null : preview.refused;
    if ('wait' in preview) {
      await request(id, bank, safe, preview.wait, available);
      return 'WAITING';
    }
    // A freeze for good can lock an honest person's money, and the story is minutes away.
    const story = ['NEW', 'PENDING'].includes(ctx.asked('HOW_IT_HAPPENED'));
    const moving = [...picture.ledger.departures, ...judged.arrivals.filter((move) => !stolen.has(move.ref))]
      .some((move) => (move.account === id || move.other === id) && move.amount >= POLICY.smallestFreeze && clock.now - move.at <= POLICY.movingMinutes * MINUTE);
    if (preview.rule.minutes === null && story && !mayFreezeBeforeStory(judged.findings, moving) && ctx.minutesLeft > pathMinutes(preview.rule) + MINUTES.ask + 1) return 'WAITING';
    // A temporary freeze may need more proof to keep. Ask for it while the freeze starts.
    if (preview.rule.minutes !== null) await request(id, bank, preview.amount, keepProof(bank, preview.amount, available), available);

    const plan = () => deps.actions.planFreeze({
      theCase, clock, account: id, bank, balance: judged.view.account?.balance ?? null, ruleVersion: ctx.ruleVersion(bank),
      earlierFreezes: judged.view.freezes.filter((f) => f.status !== 'LAPSED' && f.status !== 'RELEASED'),
      parts: [...judged.shares].map(([theftId, share]) => ({ theftId, safe: share.safe, totals: /** @type {any} */ (picture.ledger.totals.get(theftId)) })),
      choose: (amount) => {
        const choice = choose(amount);
        return 'rule' in choice ? choice : null;
      },
      reason, doubts: doubtsOf(judged),
    });
    const planned = await plan();
    // "For more, send separate requests" (DW-C11): each part has its own key and its own reservation.
    if (planned && preview.rule.repeat === 'ADDS') for (let parts = 1; parts < MAX_PARTS && await plan(); parts += 1);
    return planned ? 'WAITING' : null;
  }

  /** What a temporary freeze of this amount still needs to become permanent. @param {string} bank @param {bigint} amount @param {import('../rules/rule.js').Available} available */
  function keepProof(bank, amount, available) {
    return chooseRule({ rules: confirmRules(ctx, bank), amount, available })?.missing ?? [];
  }

  /** @param {string} id */
  function approvals(id) {
    return ctx.actions.filter((row) => row.type === 'ESCALATE' && /** @type {any} */ (row.request).account_id === id);
  }

  /** Ask for everything that is missing at the same time. @param {string} id @param {string} bank @param {bigint} amount @param {import('../rules/rule.js').Proof[]} missing @param {import('../rules/rule.js').Available} available */
  async function request(id, bank, amount, missing, available) {
    await inTransaction(pool, async (tx) => {
      if (missing.includes('STATEMENT')) await ask(tx, deps.actions, ctx, 'HOW_IT_HAPPENED', 'This bank needs the caller\'s statement');
      if (missing.includes('POLICE_REPORT')) await ask(tx, deps.actions, ctx, 'POLICE_REPORT', 'This bank needs the police report for this amount');
      if (missing.includes('APPROVAL') && !approvals(id).length) {
        await deps.actions.plan(tx, {
          theCase, at: clock.now, type: 'ESCALATE', opKey: `approve:${theCase.id}:${id}`, reason: 'The amount is above what the bank\'s desk may freeze alone',
          request: { account_id: id, amount: Number(amount), evidence: [...available.TRACE ?? [], ...available.ACCOUNT_CHECK ?? []] },
          banks: [...new Set([theCase.banks[0], bank])],
        });
      }
    });
  }

  /**
   * Keep, confirm, extend or end one hold (V3 §7E).
   * @param {typeof ctx.holds[number]} hold @returns {Promise<'KEEP' | 'WAITING' | 'ACTED'>}
   */
  async function review(hold) {
    const judged = picture.accounts.get(hold.accountId);
    // Accepted, but the bank has not started it yet. Nothing is safe before it has.
    if (picture.gaps.includes(hold.accountId) || hold.status === 'STARTING') return 'WAITING';
    const bank = judged?.view.account?.bank ?? bankOfAccount(hold.accountId);
    const verdict = judged?.decision.verdict ?? 'NONE';
    const short = judged ? [...judged.shares.values()].reduce((sum, share) => sum + share.holdShort, 0n) : hold.amount;
    const mine = ctx.actions.filter((row) => ['CONFIRM_FREEZE', 'RELEASE_FREEZE'].includes(row.type) && /** @type {any} */ (row.request).freeze_id === hold.freezeId);
    const renewals = ctx.actions.filter((row) => row.type === 'REQUEST_FREEZE' && /** @type {any} */ (row.request).account_id === hold.accountId);
    if ([...mine, ...renewals].some((row) => OPEN.includes(/** @type {any} */ (row.status)))) return 'WAITING';

    const since = (clock.now - (hold.acceptedAt?.getTime() ?? clock.now)) / MINUTE;
    const expires = hold.expiresAt ? (hold.expiresAt.getTime() - clock.now) / MINUTE : null;
    // STARTING is a freeze that the bank accepted a moment ago. Only a changed rule needs a new confirmation.
    const firm = hold.permanent && hold.status !== 'UNDER_REVIEW';
    const available = judged ? proofs(hold.accountId, judged) : {};
    const supported = short === 0n && (verdict === 'FREEZE' || verdict === 'HOLD');

    if (supported && verdict === 'FREEZE') {
      if (firm) return 'KEEP';
      const choice = chooseRule({ rules: confirmRules(ctx, bank), amount: hold.amount, available });
      const failed = mine.filter((row) => row.type === 'CONFIRM_FREEZE' && row.ruleVersion === ctx.ruleVersion(bank));
      if (choice && !choice.missing.length && failed.length < MAX_TRIES) {
        if (ctx.minutesLeft < MINUTES.confirm) return 'KEEP';
        await act(hold, bank, 'CONFIRM_FREEZE', `confirm:${hold.freezeId}:${ctx.ruleVersion(bank)}:${failed.length}`, {
          basis: choice.rule.document, evidence: choice.evidence,
        }, 'Two different signs still hold, and the freeze fits the traced money');
        return 'ACTED';
      }
      if (choice) await request(hold.accountId, bank, hold.amount, choice.missing, available);
      // Extend it while the missing proof may still come.
      const soon = expires !== null && expires <= MINUTES.reviewBefore;
      const proofMayCome = choice?.missing.every((proof) => proof !== 'POLICE_REPORT' || ctx.coming('POLICE_REPORT'));
      if (soon && proofMayCome && ctx.minutesLeft > expires + MINUTES.confirm) return extend(hold, bank, available, renewals.length);
      // Under review it does not count, so the case stays open until the new rule is read and confirmed.
      return expires === null && hold.status !== 'UNDER_REVIEW' ? 'KEEP' : 'WAITING';
    }

    // One sign: keep looking for the second until the review.
    if (supported) {
      const left = expires === null ? MINUTES.ownReview - since : expires - MINUTES.reviewBefore;
      if (left > 0 && ctx.minutesLeft > MINUTES.release + MINUTES.spare + 3) {
        await inTransaction(pool, (tx) => ask(tx, deps.actions, ctx, 'POLICE_REPORT', 'A report may be the second sign that keeps this hold'));
        return 'WAITING';
      }
    }
    const reason = short > 0n ? 'Less traced money reached the account than the freeze holds'
      : verdict === 'HOLD' ? 'No second sign appeared in time' : judged?.decision.reason ?? 'The trail no longer reaches this account';
    return release(hold, bank, available, reason);
  }

  /** @param {typeof ctx.holds[number]} hold @param {string} bank @param {'CONFIRM_FREEZE' | 'RELEASE_FREEZE'} type @param {string} opKey @param {object} fields @param {string} reason */
  async function act(hold, bank, type, opKey, fields, reason) {
    await inTransaction(pool, (tx) => deps.actions.plan(tx, {
      theCase, at: clock.now, type, opKey, reason, request: { freeze_id: hold.freezeId, ...fields },
      ruleVersion: type === 'CONFIRM_FREEZE' ? ctx.ruleVersion(bank) : undefined, banks: [...new Set([theCase.banks[0], bank])],
    }));
  }

  /** @param {typeof ctx.holds[number]} hold @param {string} bank @param {import('../rules/rule.js').Available} available @param {number} count @returns {Promise<'ACTED' | 'WAITING'>} */
  async function extend(hold, bank, available, count) {
    const rule = ctx.rules(bank, 'FREEZE').find((item) => item.minutes !== null && item.repeat === 'RENEWS' && !checkProof(item, available).missing.length);
    if (!rule) return 'WAITING';
    await inTransaction(pool, (tx) => deps.actions.plan(tx, {
      theCase, at: clock.now, type: 'REQUEST_FREEZE', opKey: `freeze:${theCase.id}:${hold.accountId}:${count}`, ruleVersion: ctx.ruleVersion(bank),
      reason: 'Extend the temporary freeze, because the missing proof may still come', banks: [...new Set([theCase.banks[0], bank])],
      request: { account_id: hold.accountId, amount: Number(hold.amount), basis: rule.document, evidence: checkProof(rule, available).evidence },
      // The same money, so nothing new is reserved.
      plan: { allocations: [], minutes: rule.minutes },
    }));
    return 'ACTED';
  }
}

/** A bank without its own confirmation rule confirms under its freeze rule (CN-01 §6). @param {Context} ctx @param {string} bank */
function confirmRules(ctx, bank) {
  const own = ctx.rules(bank, 'CONFIRM');
  return own.length ? own : ctx.rules(bank, 'FREEZE').filter((rule) => rule.minutes === null);
}

/** @param {import('../rules/rule.js').Rule} rule */
const pathMinutes = (rule) => (rule.bank === 'SKY' ? MINUTES.slowFreeze : MINUTES.freeze) + MINUTES.spare + (rule.minutes === null ? 0 : MINUTES.confirm);

/** @param {import('pg').Pool} pool @param {number} caseId @param {string} [type] only this type, and only before it is sent */
async function hasPlanned(pool, caseId, type) {
  const { rowCount } = await pool.query(
    `select 1 from actions where case_id = $1 and status = any($2) and type not in ('WATCH_ACCOUNT', 'LIST_REQUESTS') and ($3::text is null or type = $3) limit 1`,
    [caseId, type ? ['PLANNED'] : OPEN, type ?? null]);
  return Boolean(rowCount);
}

/** @param {Judged} judged */
function doubtsOf(judged) {
  const gap = [...judged.shares.values()].reduce((sum, share) => sum + share.safe - share.low, 0n);
  return [
    ...(gap > 0n ? [`Up to ${taka(gap)} of this could be the owner's own money, because nobody can prove which taka moved`] : []),
    ...judged.findings.innocent.map((fact) => fact.fact), ...judged.findings.unknown,
  ];
}

/** One step for each account whenever its decision changes. @param {import('pg').Pool} pool @param {Context} ctx @param {Picture} picture */
async function saveDecisions(pool, ctx, picture) {
  const { theCase, clock } = ctx;
  await inTransaction(pool, async (tx) => {
    const trail = [...picture.accounts.keys()];
    for (const theft of picture.thefts) {
      const reached = picture.ledger.arrivals.filter((move) => move.theftId === theft.id).map((move) => move.account);
      await tx.update(thefts).set({ trail: [...new Set(reached)] }).where(eq(thefts.id, theft.id));
    }
    await tx.update(cases).set({ banks: [...new Set([...theCase.banks, ...trail.map(bankOfAccount)])] }).where(eq(cases.id, theCase.id));
    for (const [id, judged] of picture.accounts) {
      // No decision is written about an account that we could not read.
      if (judged.view.stale) continue;
      const { verdict, reason, groups } = judged.decision;
      const tracked = [...judged.shares.values()].reduce((sum, share) => sum + share.tracked + share.held, 0n);
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'DECISION', title: `Is account ${id} involved?`,
        key: `decision:${id}:${verdict}:${groups.toSorted().join()}`,
        result: { FREEZE: 'Yes, freeze it', HOLD: 'Perhaps, hold it for a short time', WAIT: 'Not sure, keep watching', NONE: 'Not shown, leave it alone' }[verdict],
        reason: [reason, ...judged.findings.signs.map((sign) => sign.fact)].join('. '), doubts: doubtsOf(judged),
        evidence: [...judged.arrivals.map((move) => move.ref), id], banks: [...new Set([theCase.banks[0], bankOfAccount(id)])],
      });
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'TRACE', title: `Traced ${taka(tracked)} to ${id}`,
        key: `trace:${id}:${judged.arrivals.map((move) => move.ref).sort().join()}`, evidence: judged.arrivals.map((move) => move.ref),
        banks: [...new Set([theCase.banks[0], bankOfAccount(id)])],
      });
    }
  });
}

/**
 * Real evidence IDs for one account (V3 §7E).
 * @param {Context} ctx @returns {(id: string, judged: Judged) => import('../rules/rule.js').Available}
 */
function readProofs(ctx) {
  const story = ctx.statements.find((row) => row.info === 'HOW_IT_HAPPENED') ?? ctx.statements.find((row) => row.info !== 'SOURCE_OF_MONEY');
  return (id, judged) => {
    const approved = ctx.actions.filter((row) => row.type === 'ESCALATE' && row.status === 'DONE' && /** @type {any} */ (row.result)?.account_id === id)
      .map((row) => /** @type {any} */ (row.result).evidence_id);
    return {
      TRACE: [...new Set(judged.arrivals.map((move) => move.ref))].slice(0, 10),
      ...(judged.view.stale ? {} : { ACCOUNT_CHECK: [id] }),
      ...(story ? { STATEMENT: [story.evidenceId] } : {}),
      ...(ctx.policeFiles.length ? { POLICE_REPORT: ctx.policeFiles } : {}),
      ...(approved.length ? { APPROVAL: approved } : {}),
    };
  };
}

/**
 * The figures for the portal. They always add up to the loss.
 * @param {import('pg').Pool} pool @param {Context} ctx @param {Picture} picture @param {Map<string, string>} blocked
 */
async function saveSummary(pool, ctx, picture, blocked) {
  const ids = new Set(picture.thefts.map((theft) => theft.id));
  /** @param {(totals: import('../cases/ledger.js').Totals) => bigint} pick */
  const sum = (pick) => [...picture.ledger.totals].filter(([id]) => ids.has(id)).reduce((total, [, totals]) => total + pick(totals), 0n);
  return inTransaction(pool, async (tx) => {
    let confirmed = 0n;
    for (const hold of ctx.holds.filter((row) => row.status === 'ACTIVE' && row.permanent)) {
      const parts = await tx.select().from(allocations).where(eq(allocations.holdId, hold.id));
      confirmed += parts.filter((part) => ids.has(part.theftId)).reduce((total, part) => total + part.amount, 0n);
    }
    const held = sum((totals) => totals.held);
    if (confirmed > held) confirmed = held;
    const figures = {
      loss: sum((totals) => totals.loss), confirmed, temporary: held - confirmed, cash: sum((totals) => totals.cash),
      returned: sum((totals) => totals.returned), atRisk: sum((totals) => totals.free), hidden: sum((totals) => totals.hidden),
    };
    const expiries = ctx.holds.filter((row) => LIVE.includes(/** @type {any} */ (row.status)) && row.expiresAt).map((row) => Number(row.expiresAt));
    const unsure = [...picture.accounts.values()].some((judged) => ['HOLD', 'WAIT'].includes(judged.decision.verdict)) || picture.gaps.length > 0;
    await tx.update(cases).set({
      unsure, urgentAt: expiries.length ? new Date(Math.min(...expiries)) : null,
      summary: {
        figures: Object.fromEntries(Object.entries(figures).map(([name, value]) => [name, String(value)])),
        accounts: [...picture.accounts].map(([id, judged]) => ({
          id, bank: bankOfAccount(id), type: judged.view.account?.type ?? null, verdict: judged.decision.verdict, reason: judged.decision.reason,
          tracked: String([...judged.shares.values()].reduce((total, share) => total + share.tracked, 0n)),
          held: String([...judged.shares.values()].reduce((total, share) => total + share.held, 0n)),
          low: String([...judged.shares.values()].reduce((total, share) => total + share.low, 0n)),
          signs: judged.findings.signs.map((sign) => sign.fact), innocent: judged.findings.innocent.map((fact) => fact.fact),
          unknown: judged.findings.unknown, blocked: blocked.get(id) ?? null,
        })),
        moves: [...picture.ledger.arrivals, ...picture.ledger.departures.filter((move) => !picture.accounts.has(String(move.other)))]
          .filter((move) => ids.has(move.theftId))
          .map((move) => (picture.ledger.arrivals.includes(move)
            ? { ref: move.ref, from: move.other, to: move.account, amount: String(move.amount), at: move.at }
            : { ref: move.ref, from: move.account, to: move.other, amount: String(move.amount), at: move.at })),
      },
    }).where(eq(cases.id, ctx.theCase.id));
    return figures;
  });
}
/** @typedef {Awaited<ReturnType<typeof saveSummary>>} Figures */

/** Has nothing moved for a while? @param {Picture} picture @param {Context} ctx */
function quiet(picture, ctx) {
  const ids = new Set(picture.thefts.map((theft) => theft.id));
  const free = [...picture.accounts.values()].filter((judged) => [...judged.shares.values()].some((share) => share.tracked > 0n));
  if (!free.length) return true;
  const last = Math.max(ctx.theCase.openedAt.getTime(), ...[...picture.ledger.arrivals, ...picture.ledger.departures]
    .filter((move) => ids.has(move.theftId)).map((move) => move.at));
  const doubt = free.some((judged) => !judged.findings.innocent.some((fact) => fact.strong));
  return ctx.clock.now - last >= (doubt ? MINUTES.patience : MINUTES.quiet) * MINUTE;
}

/** City minutes until the next look, if nothing happens before. @param {Context} ctx @param {Picture} picture */
function nextLook(ctx, picture) {
  const { now, endsAt } = ctx.clock;
  // A bank that is not connected may not report a payment, so look there more often.
  const blind = [...picture.accounts.values()].some((judged) => !judged.view.account?.full && [...judged.shares.values()].some((share) => share.tracked > 0n));
  const starting = ctx.holds.some((hold) => hold.status === 'STARTING');
  const times = [now + (starting ? 0.5 : blind ? 1.5 : 4) * MINUTE, endsAt - 3 * MINUTE];
  for (const hold of ctx.holds) if (hold.expiresAt) times.push(hold.expiresAt.getTime() - MINUTES.reviewBefore * MINUTE);
  const future = times.filter((time) => time > now).map((time) => (time - now) / MINUTE);
  return Math.max(0.2, Math.min(...future, 4));
}

/** @param {Context} ctx @param {Picture} picture @param {Figures} figures @param {Map<string, string>} blocked @returns {import('./context.js').Closing} */
function closing(ctx, picture, figures, blocked) {
  const saved = figures.confirmed + figures.returned;
  const outcome = theftOutcome({ duplicate: false, rejected: false, loss: figures.loss, saved });
  const unknown = ctx.actions.some((row) => row.type === 'REQUEST_FREEZE' && ['UNKNOWN', 'SENT'].includes(row.status));
  const proof = [...blocked.values()].some((text) => /proof|refused/u.test(text));
  /** @type {import('../cases/words.js').Why} */
  const why = unknown ? 'UNVERIFIED' : figures.cash > 0n && figures.cash >= figures.atRisk ? 'CASHED'
    : figures.atRisk === 0n ? 'MOVED' : proof ? 'NO_PROOF' : 'NOT_ENOUGH';
  const evidence = [...new Set([
    ...picture.thefts.map((theft) => theft.transferRef), ...ctx.statements.map((row) => row.evidenceId),
    ...[...picture.accounts.values()].flatMap((judged) => judged.arrivals.map((move) => move.ref)),
  ])];
  const lines = [
    `Verified loss ${taka(figures.loss)}: confirmed freezes ${taka(figures.confirmed)}, temporary ${taka(figures.temporary)}, cash ${taka(figures.cash)}, returned ${taka(figures.returned)}, still free ${taka(figures.atRisk)}, not visible ${taka(figures.hidden)}.`,
    ...ctx.holds.map((hold) => `Freeze ${hold.freezeId} on ${hold.accountId}: ${taka(hold.amount)}, ${hold.status.toLowerCase()}, under ${hold.basis ?? 'no document'}.`),
    ...[...picture.accounts].map(([id, judged]) => `${id}: ${judged.decision.reason}.`),
    ...[...blocked].map(([id, text]) => `Not frozen at ${id}: ${text}.`),
    ...(unknown ? ['A freeze request never got an answer, so its amount is not counted.'] : []),
  ];
  return {
    outcome, evidence, unsure: unknown || figures.atRisk > 0n, report: [...new Set(lines)].join('\n'),
    message: theftMessage(ctx.language, { loss: figures.loss, frozen: figures.confirmed, returned: figures.returned, why }),
    reason: `${taka(saved)} of ${taka(figures.loss)} is safe`,
  };
}

/** What the callers say was stolen. @param {Context} ctx */
const claimedAmounts = (ctx) => [...ctx.messages, ...ctx.statements.filter((row) => row.info !== 'SOURCE_OF_MONEY')]
  .flatMap((row) => (row.reading.lost?.length ? row.reading.lost : row.reading.amounts.slice(0, 1))).filter((text) => /^\d+$/u.test(text)).map(BigInt);
