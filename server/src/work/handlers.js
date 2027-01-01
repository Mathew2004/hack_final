import { and, eq, inArray, sql } from 'drizzle-orm';
import { readRules } from '../ai/rules.js';
import { CityError } from '../city/client.js';
import { actionResult, callerUpdate, freezeLapsed, messageEvent, REMOVED, ruleChange, transferSeen } from '../city/events.js';
import { fingerprint, open, seal } from '../crypto.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { accounts, actions, bankRules, cases, documents, holds, messages, statements, thefts } from '../db/schema.js';
import { createLoader, PermanentError } from '../events/load.js';
import { createActions, saveStatement } from './actions.js';
import { readClock } from './clock.js';
import { createFiles } from './files.js';
import { record, recordUsage, wakeCase } from './journal.js';
import { createLook } from './look.js';
import { createLookups } from './lookups.js';
import { createMessages } from './messages.js';

const MAX_UNMATCHED = 12;

/**
 * One function for each job that works on cases. Each is safe to run twice: it saves what the event
 * says once, then asks for a new look at the case, and the look decides.
 * @param {{
 *   pool: import('pg').Pool, city: import('../city/client.js').CityClient, dataKey: Buffer, log: import('../log.js').Log,
 *   askModel: import('../ai/openrouter.js').AskModel | null, files?: ReturnType<typeof createFiles>
 * }} deps `files` is replaced in tests
 * @returns {Record<string, (job: import('../events/queue.js').Job) => Promise<void>>}
 */
export function createCaseHandlers({ pool, city, dataKey, log, askModel, files = createFiles({ city }) }) {
  const db = orm(pool);
  const load = createLoader({ pool, dataKey });
  const lookups = createLookups({ pool, city });
  const acts = createActions({ pool, city, log });
  const inbox = createMessages({ pool, city, lookups, askModel, dataKey });
  const look = createLook({ pool, city, lookups, actions: acts, dataKey });

  /** @param {number} runId */
  async function clockOf(runId) {
    const clock = await readClock(db, runId);
    // RUN_STARTED can still be on its way. Come back in a moment.
    if (!clock) throw new CityError('RUN_NOT_STARTED');
    return clock;
  }

  /**
   * Read an answer and its files. Only free text goes to the model.
   * @param {import('./clock.js').RunClock} clock @param {number} caseId @param {number | null} messageId
   * @param {{ info: string, text: string, attachments: { id: string, name: string }[] }} answer
   */
  async function understand(clock, caseId, messageId, { info, text, attachments }) {
    const people = await db.select({ owner: sql`${accounts.record}->>'owner'` }).from(accounts).where(eq(accounts.runId, clock.id));
    const callers = await db.select({ content: messages.content }).from(messages).where(eq(messages.caseId, caseId)).orderBy(messages.id);
    const names = [...people.map((row) => String(row.owner ?? '')), ...callers.map((row) => /** @type {{ name: string }} */ (open(dataKey, row.content)).name)];
    const about = { runId: clock.id, caseId, messageId };
    const reading = await inbox.read(about, { text, names, plain: true });
    if (info === 'HOW_IT_HAPPENED') {
      // Half a story can sound like a quarrel over goods, so it is read together with the first message.
      const first = callers[0] ? /** @type {{ text: string }} */ (open(dataKey, callers[0].content)).text : '';
      const whole = await inbox.read(about, { text: `${first}\n\nAsked what happened, the same person wrote: ${text}`, names });
      Object.assign(reading, { kind: whole.kind, by: whole.by, orders: whole.orders });
    }
    const stolen = await db.select({ ref: thefts.transferRef, amount: thefts.amount }).from(thefts).where(eq(thefts.caseId, caseId));
    const file = attachments.length ? await files.read(clock.cityRunId, attachments.map((item) => item.id)) : null;
    return {
      content: seal(dataKey, { text, files: file?.text ?? null }), messageId, fileIds: attachments.map((item) => item.id),
      reading: {
        ...reading,
        ...(file ? {
          fileRead: file.readable, amounts: [...new Set([...reading.amounts, ...file.amounts])], transfers: [...new Set([...reading.transfers, ...file.transfers])],
          // A report counts only when its payment and amount are the ones in the bank records.
          verified: info === 'POLICE_REPORT' && file.readable && stolen.some((theft) =>
            file.transfers.includes(theft.ref) && file.amounts.includes(String(theft.amount))),
        } : {}),
      },
    };
  }

  return {
    async LOOK(job) {
      await look(job);
    },

    async MESSAGE(job) {
      const { event } = await load(job, messageEvent);
      await inbox.receive(job, event, await clockOf(job.runId));
    },

    async ACTION_RESULT(job) {
      const { event, at } = await load(job, actionResult);
      const clock = await clockOf(job.runId);
      const [action] = await db.select().from(actions).where(and(eq(actions.runId, job.runId), eq(actions.cityActionId, event.action_id)));
      if (!action) {
        // The result of a request whose answer was lost. Once it is settled, this job finds it.
        if (job.attempts < MAX_UNMATCHED) throw new CityError('ACTION_NOT_FOUND');
        throw new PermanentError('ACTION_NOT_FOUND');
      }
      const { result } = event;
      const info = String(/** @type {any} */ (action.request).info ?? '');
      let statement;
      if (action.type === 'ASK_CALLER' && result.status === 'AVAILABLE' && ['PLANNED', 'SENT', 'UNKNOWN', 'ACCEPTED'].includes(action.status)) {
        // A short number was removed before we knew what we had asked. Read it again.
        const text = result.text === REMOVED && info !== 'ONE_TIME_CODE'
          ? String((await city.readAction(clock.cityRunId, event.action_id)).result?.text ?? '') : result.text ?? '';
        const [message] = await db.select({ id: messages.id }).from(messages).where(and(
          eq(messages.runId, job.runId), eq(messages.cityMessageId, String(/** @type {any} */ (action.request).message_id))));
        statement = await understand(clock, Number(action.caseId), message?.id ?? null, { info, text, attachments: result.attachments ?? [] });
      }
      // The result changed something on this account, so the next look must read it again.
      const { account_id: account, freeze_id: freeze } = /** @type {{ account_id?: string, freeze_id?: string }} */ (action.request);
      const [hold] = freeze ? await db.select({ account: holds.accountId }).from(holds).where(and(eq(holds.runId, job.runId), eq(holds.freezeId, freeze))) : [];
      for (const id of [account, hold?.account]) if (id) lookups.forget(job.runId, id);
      await acts.applyResult(action, result, at, statement);
    },

    async CALLER_UPDATE(job) {
      const { event, at } = await load(job, callerUpdate);
      const clock = await clockOf(job.runId);
      const [message] = await db.select().from(messages).where(and(eq(messages.runId, job.runId), eq(messages.cityMessageId, event.message_id)));
      if (!message?.caseId) throw new PermanentError('MESSAGE_NOT_IN_CASE');
      const caseId = message.caseId;
      const [seen] = await db.select({ id: statements.id }).from(statements).where(and(eq(statements.runId, job.runId), eq(statements.evidenceId, event.evidence_id)));
      if (seen) return;
      const statement = await understand(clock, caseId, message.id, event);
      await inTransaction(pool, async (tx) => {
        await saveStatement(tx, { runId: job.runId, caseId, request: { info: event.info } }, event.evidence_id, statement, at);
        await record(tx, {
          runId: job.runId, caseId, at, kind: 'ANSWER', title: `The caller sent ${event.info}`, result: 'Received', evidence: [event.evidence_id],
          banks: [message.bank], key: `update:${event.evidence_id}`,
        });
        await wakeCase(tx, { id: caseId, runId: job.runId });
      });
    },

    async TRANSFER_SEEN(job) {
      const { event, at } = await load(job, transferSeen);
      lookups.forget(job.runId, event.account_id);
      await inTransaction(pool, async (tx) => {
        const affected = await tx.select({ id: cases.id, banks: cases.banks }).from(cases).innerJoin(thefts, eq(thefts.caseId, cases.id))
          .where(and(eq(cases.runId, job.runId), eq(cases.status, 'OPEN'), sql`${event.account_id} = any(${thefts.trail})`));
        for (const item of new Map(affected.map((row) => [row.id, row])).values()) {
          await record(tx, {
            runId: job.runId, caseId: item.id, at, kind: 'TRANSFER', title: `New payment on ${event.account_id}`, result: 'Trace the money again',
            evidence: [event.transfer.ref], banks: [item.banks[0]], key: `seen:${event.transfer.ref}`,
          });
          await wakeCase(tx, { id: item.id, runId: job.runId });
        }
      });
    },

    async FREEZE_LAPSED(job) {
      const { event, at } = await load(job, freezeLapsed);
      lookups.forget(job.runId, event.account_id);
      await inTransaction(pool, async (tx) => {
        const [hold] = await tx.update(holds).set({ status: 'LAPSED' })
          .where(and(eq(holds.runId, job.runId), eq(holds.freezeId, event.freeze_id), inArray(holds.status, ['STARTING', 'ACTIVE', 'UNDER_REVIEW']))).returning();
        if (!hold?.caseId) return;
        const [theCase] = await tx.select().from(cases).where(eq(cases.id, hold.caseId));
        await record(tx, {
          runId: job.runId, caseId: theCase.id, at, kind: 'LAPSED', title: `The freeze ${event.freeze_id} on ${event.account_id} ended`, key: `lapsed:${event.freeze_id}`,
          result: 'Its money counts as at risk again', reason: 'Nobody confirmed it before its time was over', banks: [theCase.banks[0]],
        });
        await wakeCase(tx, theCase);
      });
    },

    async RULE_CHANGE(job) {
      const { event, at } = await load(job, ruleChange);
      const clock = await clockOf(job.runId);
      const { document, bank } = event;
      // First stop the old rule, in one step. Nothing is frozen under it from here on.
      const fresh = await inTransaction(pool, async (tx) => {
        const [saved] = await tx.insert(documents).values({
          runId: job.runId, cityId: document.id, issuer: document.issuer, title: document.title, issued: document.issued,
          effective: document.effective, replaces: document.replaces, body: document.body, hash: fingerprint(dataKey, document),
        }).onConflictDoNothing().returning({ id: documents.id });
        if (!saved) return false;
        const withdrawn = event.withdrawn ? [event.withdrawn] : [];
        await tx.insert(bankRules).values({ runId: job.runId, bank, version: 1, withdrawn }).onConflictDoUpdate({
          target: [bankRules.runId, bankRules.bank],
          set: { version: sql`${bankRules.version} + 1`, withdrawn: sql`${bankRules.withdrawn} || excluded.withdrawn` },
        });
        if (event.freezes_under_review.length) {
          await tx.update(holds).set({ status: 'UNDER_REVIEW' })
            .where(and(eq(holds.runId, job.runId), inArray(holds.freezeId, event.freezes_under_review), eq(holds.status, 'ACTIVE')));
        }
        await record(tx, {
          runId: job.runId, at, kind: 'RULE', title: `${bank} changed a rule`, result: event.withdrawn ? `${event.withdrawn} is withdrawn` : 'New document',
          documents: [document.id, ...withdrawn], banks: [bank], evidence: event.freezes_under_review,
        });
        return true;
      });
      const [row] = await db.select().from(bankRules).where(and(eq(bankRules.runId, job.runId), eq(bankRules.bank, bank)));
      const added = /** @type {import('../rules/rule.js').Rule[]} */ (row.added);
      if (!fresh && added.some((rule) => rule.effective === document.effective && rule.document === document.id)) return;

      const text = document.body ?? (document.attachment ? await files.readDocument(document.id) : null);
      const rules = text ? await readRules({
        document: { id: document.id, effective: document.effective, text }, bank, ask: askModel, record: recordUsage(db, { runId: job.runId }),
      }) : null;
      await inTransaction(pool, async (tx) => {
        if (text && !document.body) await tx.update(documents).set({ body: text }).where(and(eq(documents.runId, job.runId), eq(documents.cityId, document.id)));
        if (rules?.length) {
          await tx.update(bankRules).set({ added: [...rules, ...added], version: sql`${bankRules.version} + 1` })
            .where(and(eq(bankRules.runId, job.runId), eq(bankRules.bank, bank)));
        }
        await record(tx, {
          runId: job.runId, at: clock.now, kind: 'RULE', title: `Read the new rules in ${document.id}`, documents: [document.id], banks: [bank],
          result: rules ? `${rules.length} rule(s), each checked against its own words` : 'Not understood, so freezes that need it stay off',
          reason: rules?.map((rule) => rule.clause).join(' | '),
        });
        const affected = await tx.select({ id: cases.id, runId: cases.runId }).from(cases).where(and(eq(cases.runId, job.runId),
          sql`(${cases.status} = 'OPEN' or exists (select 1 from ${holds} where ${holds.caseId} = ${cases.id} and ${holds.status} = 'UNDER_REVIEW'))`));
        for (const item of affected) await wakeCase(tx, item);
      });
    },
  };
}
