import { and, eq, sql } from 'drizzle-orm';
import { CityError, MAY_HAVE_WORKED } from '../city/client.js';
import { open, seal } from '../crypto.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { cases, holds, messages } from '../db/schema.js';
import { readClock } from './clock.js';
import { loadContext } from './context.js';
import { record, wakeCase } from './journal.js';
import { LIVE } from './picture.js';
import { lookAtRelease } from './release.js';
import { lookAtTheft } from './theft.js';

/**
 * One look at one case: settle what is unknown, decide, send, and plan the next look.
 * Nothing waits for a person, and a look can be repeated after a crash.
 * @param {import('./theft.js').Deps & { city: import('../city/client.js').CityClient }} deps
 */
export function createLook(deps) {
  const { pool, city, actions, dataKey } = deps;
  const db = orm(pool);

  /** @param {number} caseId */
  const load = async (caseId) => (await db.select().from(cases).where(eq(cases.id, caseId)))[0];

  /** Open the case at the City and attach every message. @param {import('./actions.js').CaseRow} theCase @param {import('./clock.js').RunClock} clock */
  async function attach(theCase, clock) {
    const waiting = await db.select().from(messages).where(and(eq(messages.caseId, theCase.id), eq(messages.attached, false))).orderBy(messages.id);
    let cityCaseId = theCase.cityCaseId;
    for (const message of waiting) {
      try {
        if (cityCaseId) await city.addMessage(clock.cityRunId, cityCaseId, message.cityMessageId);
        else cityCaseId = await city.openCase(clock.cityRunId, [message.cityMessageId]);
      } catch (error) {
        // An earlier request without an answer did work: the City names the case.
        const mine = error instanceof CityError && error.code === 'MESSAGE_IN_CASE' && error.caseId && (!cityCaseId || cityCaseId === error.caseId);
        if (!mine) throw error;
        cityCaseId = error.caseId ?? null;
      }
      await inTransaction(pool, async (tx) => {
        await tx.update(cases).set({ cityCaseId }).where(eq(cases.id, theCase.id));
        await tx.update(messages).set({ attached: true }).where(eq(messages.id, message.id));
        await record(tx, {
          runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'CASE', banks: [theCase.banks[0]], key: `message:${message.cityMessageId}`,
          title: theCase.cityCaseId === null && cityCaseId ? 'Open the case' : 'Add a message to the case', result: 'Done', evidence: [message.cityMessageId],
        });
      });
    }
    return /** @type {import('./actions.js').CaseRow} */ ({ ...theCase, cityCaseId });
  }

  /** Is every hold still what we think? @param {import('./context.js').Context} ctx */
  async function holdsAreTrue(ctx) {
    let same = true;
    for (const hold of ctx.holds.filter((row) => LIVE.includes(/** @type {any} */ (row.status)))) {
      const shown = await city.readFreeze(ctx.clock.cityRunId, hold.freezeId);
      const permanent = shown.kind === 'PERMANENT';
      if (shown.status === hold.status && permanent === hold.permanent && BigInt(shown.amount) === hold.amount) continue;
      same = false;
      await inTransaction(pool, async (tx) => {
        await tx.update(holds).set({ status: shown.status, permanent, amount: BigInt(shown.amount) }).where(eq(holds.id, hold.id));
        await record(tx, {
          runId: ctx.clock.id, caseId: ctx.theCase.id, at: ctx.clock.now, kind: 'CORRECTION', banks: ctx.theCase.banks.slice(0, 1),
          title: `The bank shows something else for ${hold.freezeId}`, result: `${shown.amount} Tk, ${shown.kind.toLowerCase()}, ${shown.status.toLowerCase()}`,
        });
      });
    }
    return same;
  }

  /** @param {import('./context.js').Context} ctx @param {import('./context.js').Closing} closing */
  async function close(ctx, closing) {
    const { theCase, clock } = ctx;
    await inTransaction(pool, async (tx) => {
      await tx.update(cases).set({
        status: 'CLOSING', outcome: closing.outcome, unsure: closing.unsure, messageToCaller: seal(dataKey, closing.message), reportToBank: seal(dataKey, closing.report),
        summary: sql`coalesce(${cases.summary}, '{}'::jsonb) || ${JSON.stringify({ evidence: closing.evidence, reason: closing.reason })}::jsonb`,
      }).where(eq(cases.id, theCase.id));
    });
    await finish(await load(theCase.id), clock);
  }

  /** Send the closing, or find out whether an earlier one arrived. @param {import('./actions.js').CaseRow} theCase @param {import('./clock.js').RunClock} clock */
  async function finish(theCase, clock) {
    let late = false;
    try {
      await city.closeCase(clock.cityRunId, String(theCase.cityCaseId), {
        outcome: String(theCase.outcome), message_to_caller: String(open(dataKey, /** @type {Buffer} */ (theCase.messageToCaller))),
        report_to_bank: String(open(dataKey, /** @type {Buffer} */ (theCase.reportToBank))), evidence: /** @type {any} */ (theCase.summary)?.evidence ?? [],
      });
    } catch (error) {
      if (!(error instanceof CityError)) throw error;
      if (error.code === 'RUN_FINISHED') late = true;
      // Closed already means that an earlier request worked.
      else if (error.code !== 'CASE_CLOSED') throw error;
    }
    await inTransaction(pool, async (tx) => {
      await tx.update(cases).set({ status: 'CLOSED', closedAt: new Date(clock.now), urgentAt: null }).where(eq(cases.id, theCase.id));
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'CLOSE', title: 'Close the case', key: 'close', banks: theCase.banks,
        result: late ? 'The run ended first, so the City did not take it' : theCase.outcome ?? undefined,
        reason: /** @type {any} */ (theCase.summary)?.reason, evidence: /** @type {any} */ (theCase.summary)?.evidence ?? [],
      });
    });
  }

  /** @param {{ caseId: number | null, runId: number }} job */
  return async function look(job) {
    const clock = await readClock(db, job.runId);
    let theCase = await load(Number(job.caseId));
    if (!clock) return inTransaction(pool, (tx) => wakeCase(tx, theCase, 2));
    if (clock.status !== 'RUNNING') {
      if (theCase.status === 'CLOSED') return;
      return inTransaction(pool, (tx) => record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'CLOSE', key: 'run-ended', banks: theCase.banks.slice(0, 1),
        title: 'The run ended before this case was closed', result: 'Not closed',
      }));
    }
    const reviewed = theCase.status === 'CLOSED' && await underReview(theCase);
    if (theCase.status === 'CLOSED' && !reviewed) return;
    if (theCase.status === 'CLOSING') return finish(theCase, clock);

    if (!reviewed) theCase = await attach(theCase, clock);
    await actions.settle(theCase, clock);
    const ctx = await loadContext({ db, theCase, clock });
    const result = theCase.kind === 'RELEASE' ? await lookAtRelease(deps, ctx) : await lookAtTheft(deps, ctx);
    await actions.sendPlanned(theCase, clock);
    if ('close' in result && !reviewed) {
      // The bank's own records have the last word on what is frozen.
      const same = await holdsAreTrue(ctx).catch((error) => {
        if (error instanceof CityError && MAY_HAVE_WORKED.includes(error.code)) return ctx.minutesLeft < 2;
        throw error;
      });
      if (same) return close(ctx, result.close);
    }
    const minutes = 'nextMinutes' in result ? result.nextMinutes : 1;
    await inTransaction(pool, (tx) => wakeCase(tx, theCase, minutes * clock.secondsPerMinute));
  };

  /** A changed rule opens a closed case again for this one thing. @param {import('./actions.js').CaseRow} theCase */
  async function underReview(theCase) {
    return (await db.$count(holds, and(eq(holds.caseId, theCase.id), eq(holds.status, 'UNDER_REVIEW')))) > 0;
  }
}
