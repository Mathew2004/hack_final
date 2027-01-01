import { and, asc, eq } from 'drizzle-orm';
import { MINUTES } from '../cases/policy.js';
import { actions, bankRules, holds, messages, statements } from '../db/schema.js';
import { LIBRARY } from '../rules/library.js';
import { rulesInForce } from '../rules/rule.js';
import { OPEN } from './actions.js';

/** @typedef {import('../ai/read.js').Reading} Reading */
/** @typedef {typeof messages.$inferSelect & { reading: Reading }} MessageRow */
/** @typedef {typeof statements.$inferSelect & { reading: Reading & { verified?: boolean } }} StatementRow */

const PREFIXES = /** @type {Record<string, string>} */ ({ BC: 'BCB', DW: 'DOEL', NB: 'NEON', OH: 'OHB', SK: 'SKY' });
/** @param {string} accountId */
export const bankOfAccount = (accountId) => PREFIXES[accountId.slice(0, 2)] ?? 'UNKNOWN';

/**
 * Everything we saved about one case, with the questions that every decision asks of it.
 * @param {{ db: import('../db/drizzle.js').Db, theCase: import('./actions.js').CaseRow, clock: import('./clock.js').RunClock }} input
 */
export async function loadContext({ db, theCase, clock }) {
  const [inCase, answers, acts, held, changes] = await Promise.all([
    db.select().from(messages).where(eq(messages.caseId, theCase.id)).orderBy(asc(messages.id)),
    db.select().from(statements).where(eq(statements.caseId, theCase.id)).orderBy(asc(statements.id)),
    db.select().from(actions).where(eq(actions.caseId, theCase.id)).orderBy(asc(actions.id)),
    db.select().from(holds).where(and(eq(holds.runId, clock.id), eq(holds.caseId, theCase.id))),
    db.select().from(bankRules).where(eq(bankRules.runId, clock.id)),
  ]);
  const messageRows = /** @type {MessageRow[]} */ (inCase);
  const statementRows = /** @type {StatementRow[]} */ (answers);

  /** @param {string} bank */
  const changesAt = (bank) => changes.find((row) => row.bank === bank);

  /** @param {string} info @returns {'NEW' | 'PENDING' | 'LATER' | 'ANSWERED' | 'NONE'} */
  function asked(info) {
    if (statementRows.some((row) => row.info === info)) return 'ANSWERED';
    const asks = acts.filter((row) => row.type === 'ASK_CALLER' && /** @type {any} */ (row.request).info === info);
    if (!asks.length) return 'NEW';
    if (asks.some((row) => OPEN.includes(/** @type {any} */ (row.status)))) return 'PENDING';
    return asks.some((row) => /** @type {any} */ (row.result)?.status === 'LATER') ? 'LATER' : 'NONE';
  }

  return {
    theCase, clock, messages: messageRows, statements: statementRows, actions: acts, holds: held, asked,
    /** The caller may still send it. @param {string} info */
    coming: (info) => ['NEW', 'PENDING', 'LATER'].includes(asked(info)),
    storyFits: statementRows.some((row) => row.info === 'HOW_IT_HAPPENED' && ['UNAUTHORIZED', 'DECEIVED', 'UNCLEAR', 'FOLLOW_UP'].includes(row.reading.kind)),
    policeReport: statementRows.some((row) => row.info === 'POLICE_REPORT' && row.reading.verified === true),
    language: messageRows[0]?.reading?.language ?? 'en',
    /** @param {string} bank @param {import('../rules/rule.js').Rule['action']} action */
    rules: (bank, action) => rulesInForce({
      library: LIBRARY, bank, action, at: clock.now,
      changes: /** @type {import('../rules/rule.js').RunChanges | undefined} */ (changesAt(bank)),
    }),
    /** @param {string} bank */
    ruleVersion: (bank) => changesAt(bank)?.version ?? 0,
    minutesLeft: (clock.endsAt - clock.now) / 60000,
    /** An open request that can still change the result. @type {() => boolean} */
    busy: () => acts.some((row) => OPEN.includes(/** @type {any} */ (row.status)) && !['WATCH_ACCOUNT', 'LIST_REQUESTS'].includes(row.type)),
  };
}
/** @typedef {Awaited<ReturnType<typeof loadContext>>} Context */

/**
 * @typedef {{
 *   outcome: string, message: string, report: string, evidence: string[], unsure: boolean, reason: string
 * }} Closing
 * @typedef {{ close: Closing } | { nextMinutes: number }} Look what to do after one look at a case
 */

/** Plan a question once. @param {import('../db/drizzle.js').Db} tx @param {import('./actions.js').Actions} acts @param {Context} ctx @param {string} info @param {string} reason */
export async function ask(tx, acts, ctx, info, reason) {
  if (ctx.asked(info) !== 'NEW' || ctx.minutesLeft < MINUTES.ask + MINUTES.spare) return;
  const message = ctx.messages[0];
  await acts.plan(tx, {
    theCase: ctx.theCase, at: ctx.clock.now, type: 'ASK_CALLER', opKey: `ask:${ctx.theCase.id}:${info}:${message.cityMessageId}`, reason,
    request: { info, message_id: message.cityMessageId },
  });
}
