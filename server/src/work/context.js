import { and, asc, eq } from 'drizzle-orm';
import { MINUTES } from '../cases/policy.js';
import { actions, bankRules, holds, messages, statements, thefts } from '../db/schema.js';
import { LIBRARY } from '../rules/library.js';
import { rulesInForce } from '../rules/rule.js';
import { OPEN } from './actions.js';

/** @typedef {import('../ai/read.js').Reading & { file?: import('./files.js').FileReading }} Reading */
/** @typedef {typeof messages.$inferSelect & { reading: Reading }} MessageRow */
/** @typedef {typeof statements.$inferSelect & { reading: Reading }} StatementRow */

const PREFIXES = /** @type {Record<string, string>} */ ({ BC: 'BCB', DW: 'DOEL', NB: 'NEON', OH: 'OHB', SK: 'SKY' });
/** @param {string} accountId */
export const bankOfAccount = (accountId) => PREFIXES[accountId.slice(0, 2)] ?? 'UNKNOWN';

/**
 * Police reports of one case. A report counts only when its payment and its amount are the ones in
 * the bank records, and only for the case of the caller who gave it.
 * @param {import('../db/drizzle.js').Db} db @param {number} caseId
 */
export async function policeReports(db, caseId) {
  const [sent, answered, stolen] = await Promise.all([
    db.select({ fileIds: messages.fileIds, reading: messages.reading }).from(messages).where(eq(messages.caseId, caseId)),
    db.select({ fileIds: statements.fileIds, reading: statements.reading }).from(statements).where(eq(statements.caseId, caseId)),
    db.select({ ref: thefts.transferRef, amount: thefts.amount }).from(thefts).where(eq(thefts.caseId, caseId)),
  ]);
  const reports = [...sent, ...answered].map((row) => ({ ids: row.fileIds, file: /** @type {Reading | null} */ (row.reading)?.file }))
    .filter((row) => row.file?.readable && row.file.police);
  const total = String(stolen.reduce((sum, theft) => sum + theft.amount, 0n));
  const fits = reports.filter(({ file }) => stolen.some((theft) => file?.transfers.includes(theft.ref)
    && (file.amounts.includes(String(theft.amount)) || file.amounts.includes(total))));
  return { files: fits.flatMap((row) => row.ids), conflict: stolen.length > 0 && reports.length > fits.length };
}

/**
 * Everything we saved about one case, with the questions that every decision asks of it.
 * @param {{ db: import('../db/drizzle.js').Db, theCase: import('./actions.js').CaseRow, clock: import('./clock.js').RunClock }} input
 */
export async function loadContext({ db, theCase, clock }) {
  const [inCase, answers, acts, held, changes, police] = await Promise.all([
    db.select().from(messages).where(eq(messages.caseId, theCase.id)).orderBy(asc(messages.id)),
    db.select().from(statements).where(eq(statements.caseId, theCase.id)).orderBy(asc(statements.id)),
    db.select().from(actions).where(eq(actions.caseId, theCase.id)).orderBy(asc(actions.id)),
    db.select().from(holds).where(and(eq(holds.runId, clock.id), eq(holds.caseId, theCase.id))),
    db.select().from(bankRules).where(eq(bankRules.runId, clock.id)),
    policeReports(db, theCase.id),
  ]);
  const messageRows = /** @type {MessageRow[]} */ (inCase);
  const statementRows = /** @type {StatementRow[]} */ (answers);

  /** @param {string} bank */
  const changesAt = (bank) => changes.find((row) => row.bank === bank);

  /** @param {string} info @returns {'NEW' | 'PENDING' | 'LATER' | 'ANSWERED' | 'NONE'} */
  function asked(info) {
    if (statementRows.some((row) => row.info === info) || (info === 'POLICE_REPORT' && police.files.length)) return 'ANSWERED';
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
    /** File IDs of police reports that match the bank records. */
    policeFiles: police.files, policeConflict: police.conflict, policeReport: police.files.length > 0,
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
