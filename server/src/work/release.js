import { and, eq } from 'drizzle-orm';
import { decideRelease } from '../cases/decide.js';
import { MINUTES, POLICY } from '../cases/policy.js';
import { accountFindings } from '../cases/signs.js';
import { taka, words } from '../cases/words.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { cases, holds, messages, statements, thefts } from '../db/schema.js';
import { chooseRule } from '../rules/rule.js';
import { OPEN } from './actions.js';
import { ask, bankOfAccount } from './context.js';
import { record } from './journal.js';
import { buildPicture, LIVE } from './picture.js';

const MAX_TRIES = 2;

/**
 * Someone says that their own money is frozen by mistake (V3 §7E, Release review).
 * The caller learns the result and never who reported the theft.
 * @param {import('./theft.js').Deps} deps @param {import('./context.js').Context} ctx
 * @returns {Promise<import('./context.js').Look>}
 */
export async function lookAtRelease(deps, ctx) {
  const { pool, lookups, actions } = deps;
  const db = orm(pool);
  const { theCase, clock } = ctx;
  const owned = [...new Set(ctx.messages.flatMap((message) => message.accounts))];
  const named = [...new Set(ctx.messages.flatMap((message) => message.reading.accounts))];
  if (named.length && !named.some((id) => owned.includes(id))) {
    return { close: {
      outcome: 'REJECTED', message: words('PRIVATE', ctx.language), unsure: false, evidence: [],
      report: 'The caller asked about an account that is not theirs. Nothing was shared or changed.', reason: 'The caller does not own the account',
    } };
  }

  const wanted = named.some((id) => owned.includes(id)) ? owned.filter((id) => named.includes(id)) : owned;
  const views = new Map(await Promise.all(wanted.map(async (id) => /** @type {const} */ ([id, await lookups.account(clock, id)]))));
  if ([...views.values()].some((view) => view?.stale) && ctx.minutesLeft > 5) return { nextMinutes: 0.5 };
  // A record read a moment ago can still show a freeze that the bank has just lifted.
  const lifted = new Set(ctx.actions.filter((row) => row.type === 'RELEASE_FREEZE' && row.status === 'DONE').map((row) => /** @type {any} */ (row.request).freeze_id));
  const freezes = [...views].flatMap(([id, view]) => (view?.freezes ?? [])
    .filter((freeze) => LIVE.includes(/** @type {any} */ (freeze.status)) && !lifted.has(freeze.freeze_id)).map((freeze) => ({ ...freeze, account_id: id })));
  const released = lifted.size;
  if (!freezes.length && !released) {
    return { close: {
      outcome: 'REJECTED', message: words('NO_FREEZE', ctx.language), unsure: false, evidence: wanted,
      report: 'No fraud freeze was found on the caller\'s own accounts.', reason: 'There is no freeze to release',
    } };
  }

  await inTransaction(pool, (tx) => ask(tx, actions, ctx, 'SOURCE_OF_MONEY', 'Only the owner can say where the money came from'));
  const waited = (clock.now - theCase.openedAt.getTime()) / 60000;
  const answer = ctx.asked('SOURCE_OF_MONEY');
  if ((answer === 'PENDING' || answer === 'NEW' || (answer === 'LATER' && waited < 20)) && ctx.minutesLeft > MINUTES.release + 6) return { nextMinutes: 2 };

  let kept = 0;
  let unsure = false;
  const reasons = [];
  for (const freeze of freezes) {
    const view = /** @type {import('./lookups.js').AccountView} */ (views.get(freeze.account_id));
    const { decision, payment, doubts } = await judge(freeze, view);
    const bank = bankOfAccount(freeze.account_id);
    const banks = [...new Set([theCase.banks[0], bank])];
    await inTransaction(pool, async (tx) => {
      // A freeze from an earlier shift gets a record too, so that its release can be followed.
      await tx.insert(holds).values({
        runId: clock.id, freezeId: freeze.freeze_id, accountId: freeze.account_id, amount: BigInt(freeze.amount),
        permanent: freeze.kind === 'PERMANENT', status: freeze.status, basis: freeze.basis,
      }).onConflictDoNothing();
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'DECISION', banks, doubts, reason: decision.reason,
        title: `Should the freeze of ${taka(freeze.amount)} on ${freeze.account_id} be lifted?`,
        result: decision.release ? 'Yes, release it' : decision.unsure ? 'Keep it, we could not verify' : 'No, it stays',
        evidence: [freeze.account_id, ...(payment ? [payment] : []), ...ctx.statements.map((row) => row.evidenceId)],
        key: `release:${freeze.freeze_id}:${decision.release}:${decision.unsure}`,
      });
    });
    reasons.push(`Freeze ${freeze.freeze_id} on ${freeze.account_id}, ${taka(freeze.amount)}: ${decision.reason}.`);
    if (!decision.release) {
      kept += 1;
      unsure ||= decision.unsure;
      continue;
    }

    const tries = ctx.actions.filter((row) => row.type === 'RELEASE_FREEZE' && /** @type {any} */ (row.request).freeze_id === freeze.freeze_id);
    if (tries.some((row) => OPEN.includes(/** @type {any} */ (row.status)))) return { nextMinutes: 1 };
    const statement = ctx.statements.find((row) => row.info === 'SOURCE_OF_MONEY') ?? ctx.statements[0];
    const available = { ACCOUNT_CHECK: [freeze.account_id], ...(payment ? { TRACE: [payment] } : {}), ...(statement ? { STATEMENT: [statement.evidenceId] } : {}) };
    // A release names no document. If a changed rule says nothing about releases, send all the proof we have.
    const rule = chooseRule({ rules: ctx.rules(bank, 'RELEASE'), amount: BigInt(freeze.amount), available }) ?? { missing: [], evidence: Object.values(available).flat() };
    if (rule.missing.length || tries.length >= MAX_TRIES || ctx.minutesLeft < MINUTES.release) {
      kept += 1;
      unsure = true;
      reasons.push(rule.missing.length ? `The bank asks for more proof: ${rule.missing.join(', ')}.` : 'The bank did not accept the release.');
      continue;
    }
    await inTransaction(pool, (tx) => actions.plan(tx, {
      theCase, at: clock.now, type: 'RELEASE_FREEZE', opKey: `release:${freeze.freeze_id}:${theCase.id}:${tries.length}`, reason: decision.reason, banks,
      request: { freeze_id: freeze.freeze_id, reason: decision.reason, evidence: rule.evidence },
    }));
    return { nextMinutes: 1 };
  }
  if (ctx.busy() && ctx.minutesLeft > MINUTES.spare) return { nextMinutes: 1 };

  const text = released ? (kept ? 'RELEASED_PARTLY' : 'RELEASED') : unsure ? 'RELEASE_UNSURE' : 'RELEASE_REFUSED';
  await db.update(cases).set({ unsure }).where(eq(cases.id, theCase.id));
  return { close: {
    outcome: released ? 'RELEASED' : 'RELEASE_REFUSED', message: words(text, ctx.language), unsure,
    evidence: [...wanted, ...ctx.statements.map((row) => row.evidenceId)],
    report: [`${released} freeze(s) released, ${kept} kept.`, ...reasons].join('\n'), reason: reasons[0] ?? 'The freeze was lifted',
  } };

  /** @param {typeof freezes[number]} freeze @param {import('./lookups.js').AccountView} view */
  async function judge(freeze, view) {
    const id = freeze.account_id;
    const incoming = view.history.filter((t) => t.to === id && t.from && t.from !== 'CASH').sort((a, b) => b.at - a.at);
    // The payment that was frozen: the same amount, or the latest that covers it.
    const frozen = BigInt(freeze.amount);
    const payment = incoming.find((t) => t.amount === frozen) ?? incoming.find((t) => t.amount > frozen) ?? incoming[0];
    const older = incoming.filter((t) => payment && t.ref !== payment.ref && t.from === payment.from
      && payment.at - t.at > POLICY.dealingsAgeHours * 3600 * 1000);

    // What the owner says must fit the records. If it does not, the freeze stays (NB-M03 §2.3).
    const claimed = ctx.statements.filter((row) => row.info === 'SOURCE_OF_MONEY').flatMap((row) => row.reading.amounts)
      .filter((text) => /^\d+$/u.test(text)).map(BigInt);
    const fits = !claimed.length || claimed.some((amount) => incoming.some((t) => t.amount === amount));
    const saidSomething = ctx.asked('SOURCE_OF_MONEY') === 'ANSWERED';

    const [ours] = await db.select().from(holds).where(and(eq(holds.runId, clock.id), eq(holds.freezeId, freeze.freeze_id)));
    const soon = payment ? view.history.filter((t) => t.from === id && t.at >= payment.at && t.at - payment.at <= POLICY.forwardWithinMinutes * 60000) : [];
    /** @param {import('../cases/ledger.js').Transfer} t @param {string | null} other */
    const asMove = (t, other) => ({ theftId: 0, ref: t.ref, amount: t.amount, at: t.at, account: id, other });
    const findings = accountFindings({
      account: view.account, history: view.history, now: clock.now, victimAccounts: [], stolenRefs: [], dealtBefore: null, otherVictims: 0,
      arrivals: payment ? [asMove(payment, payment.from)] : [], departures: soon.map((t) => asMove(t, t.to)),
    });
    const regular = older.length > 0 || findings.innocent.some((fact) => fact.strong);
    const explained = regular && fits && saidSomething;
    const doubts = [...findings.unknown, ...(fits ? [] : ['The amount in the explanation is not in the bank records']), ...(saidSomething ? [] : ['The owner gave no explanation'])];

    if (ours?.caseId) {
      const original = await db.select({ accounts: messages.accounts }).from(messages).where(eq(messages.caseId, ours.caseId));
      const reports = await db.select().from(statements).where(eq(statements.caseId, ours.caseId));
      const picture = await buildPicture(deps, {
        clock, caseId: ours.caseId, victimAccounts: original.flatMap((row) => row.accounts), explained: new Set(explained ? [id] : []),
        policeReport: reports.some((row) => row.info === 'POLICE_REPORT' && /** @type {any} */ (row.reading)?.verified === true),
        storyFits: reports.some((row) => row.info === 'HOW_IT_HAPPENED' && ['UNAUTHORIZED', 'DECEIVED', 'UNCLEAR', 'FOLLOW_UP'].includes(/** @type {any} */ (row.reading)?.kind)),
      });
      // If the report turned out not to be a theft, nothing supports this freeze any more.
      const credible = picture.thefts.some((theft) => theft.credible);
      const judged = credible ? picture.accounts.get(id) : undefined;
      const holdShort = judged ? [...judged.shares.values()].reduce((sum, share) => sum + share.holdShort, 0n) : credible ? frozen : 0n;
      return {
        payment: judged?.arrivals[0]?.ref ?? payment?.ref, doubts,
        decision: decideRelease({ ours: true, verdict: judged?.decision.verdict ?? 'NONE', holdShort, signs: 0, tracedHere: true, explained }),
      };
    }
    const traced = await db.select({ trail: thefts.trail }).from(thefts).where(and(eq(thefts.runId, clock.id), eq(thefts.credible, true)));
    return {
      payment: payment?.ref, doubts,
      decision: decideRelease({
        ours: false, verdict: null, holdShort: 0n, signs: regular ? 0 : findings.signs.length, explained,
        tracedHere: traced.some((row) => row.trail.includes(id)),
      }),
    };
  }
}

