import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { answerQuestion, readText } from '../ai/read.js';
import { asksBalance, complainsAboutFreeze } from '../ai/local.js';
import { balanceMessage, words } from '../cases/words.js';
import { open, seal } from '../crypto.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { cases, documents, llmCalls, messages, notices, thefts } from '../db/schema.js';
import { record, recordUsage, wakeCase } from './journal.js';
import { LIVE } from './picture.js';

const RUN_BUDGET_USD = 0.5;
const MAX_REPLIES = 2;
const SHORT_DOCUMENT = 1300;

/** Such as "Friday 2027-01-01". The city is at UTC+6. @param {number} now */
function cityDay(now) {
  const local = new Date(now + 6 * 3600 * 1000);
  return `${local.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })} ${local.toISOString().slice(0, 10)}`;
}

/**
 * Understand a message and decide where it belongs (V3 §7, Matching messages).
 * @param {{
 *   pool: import('pg').Pool, city: import('../city/client.js').CityClient, lookups: import('./lookups.js').Lookups,
 *   askModel: import('../ai/openrouter.js').AskModel | null, dataKey: Buffer, files: ReturnType<typeof import('./files.js').createFiles>
 * }} deps
 */
export function createMessages({ pool, city, lookups, askModel, dataKey, files }) {
  const db = orm(pool);

  /** No model once the run has used its budget. @param {number} runId */
  async function modelFor(runId) {
    if (!askModel) return null;
    const [{ spent }] = await db.select({ spent: sql`coalesce(sum(${llmCalls.cost}), 0) < ${RUN_BUDGET_USD}` }).from(llmCalls).where(eq(llmCalls.runId, runId));
    return spent ? askModel : null;
  }

  /**
   * Read free text into fields. Structured answers need no model.
   * @param {{ runId: number, caseId?: number | null, messageId?: number | null }} about
   * @param {{ text: string, names: string[], plain?: boolean }} input
   */
  async function read(about, { text, names, plain = false }) {
    return readText({ text, names, ask: plain ? null : await modelFor(about.runId), record: recordUsage(db, about) });
  }

  /**
   * @param {import('../events/queue.js').Job} job @param {import('zod').infer<typeof import('../city/events.js').messageEvent>} event
   * @param {import('./clock.js').RunClock} clock
   */
  async function receive(job, event, clock) {
    await db.insert(messages).values({
      runId: job.runId, cityMessageId: event.id, bank: event.bank, customerId: event.customer.id, accounts: event.customer.accounts,
      content: seal(dataKey, { text: event.text, name: event.customer.name }), cityAt: new Date(event.at), fileIds: event.attachments.map((item) => item.id),
    }).onConflictDoNothing();
    let message = (await db.select().from(messages).where(and(eq(messages.runId, job.runId), eq(messages.cityMessageId, event.id))))[0];
    if (!message.reading) {
      const reading = await read({ runId: job.runId, messageId: message.id }, { text: event.text, names: [event.customer.name] });
      // The bank attached this ID itself, so it comes first. It is still checked against the records.
      if (event.transfer_ref) reading.transfers = [...new Set([event.transfer_ref, ...reading.transfers])];
      // "I cannot take my money out" can sound like a theft. The bank record knows what it is.
      if (reading.kind !== 'UNFREEZE_REQUEST' && complainsAboutFreeze(event.text) && await hasFreeze(event.customer.accounts, clock)) {
        Object.assign(reading, { kind: 'UNFREEZE_REQUEST', by: `${reading.by} and the bank record` });
      }
      [message] = await db.update(messages).set({ reading }).where(eq(messages.id, message.id)).returning();
    }
    const reading = /** @type {import('./context.js').Reading} */ (message.reading);

    if (['SPAM', 'QUESTION', 'THANKS'].includes(reading.kind)) return reply(message, reading, event.text, event.customer.name, clock);
    const theCase = await place(message, reading, clock);
    await db.update(llmCalls).set({ caseId: theCase.id }).where(and(eq(llmCalls.messageId, message.id), isNull(llmCalls.caseId)));
    if (message.fileIds.length && !reading.file) await readAttached(message, reading, theCase, clock);
  }

  /**
   * A receipt or a police report that came with the message. The case is already open and at work,
   * because a scan can take a while. What the file says is a claim, like the text.
   * @param {typeof messages.$inferSelect} message @param {import('./context.js').Reading} reading
   * @param {typeof cases.$inferSelect} theCase @param {import('./clock.js').RunClock} clock
   */
  async function readAttached(message, reading, theCase, clock) {
    const { text, ...file } = await files.read(clock.cityRunId, message.fileIds);
    const merged = {
      ...reading, file, transfers: [...new Set([...reading.transfers, ...file.transfers])], amounts: [...new Set([...reading.amounts, ...file.amounts])],
    };
    await inTransaction(pool, async (tx) => {
      await tx.update(messages).set({ reading: merged }).where(eq(messages.id, message.id));
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'FILE', banks: [message.bank], key: `file:${message.cityMessageId}`, evidence: message.fileIds,
        title: 'Read the attached file', result: !file.readable ? 'Not readable' : file.police ? 'Looks like a police report' : 'Read',
        reason: file.readable ? `It names ${file.transfers.length} payment(s) and ${file.amounts.length} amount(s), to compare with the bank records` : 'We ask for what is missing instead',
      });
      await wakeCase(tx, theCase);
    });
  }

  /** @param {string[]} own @param {import('./clock.js').RunClock} clock */
  async function hasFreeze(own, clock) {
    const views = await Promise.all(own.map((id) => lookups.account(clock, id)));
    // A record that we could not read now proves nothing, so the person's own words count.
    return views.some((view) => view?.stale || view?.freezes.some((freeze) => LIVE.includes(/** @type {any} */ (freeze.status))));
  }

  /**
   * Find the open case of the same matter, or start one. One message at a time for each run, so two
   * callers can never open two cases for one payment.
   * @param {typeof messages.$inferSelect} message @param {import('./context.js').Reading} reading @param {import('./clock.js').RunClock} clock
   */
  async function place(message, reading, clock) {
    const ref = reading.transfers[0];
    const payment = ref ? await lookups.transfer(clock, ref) : null;
    // Only someone whose own account paid may join another caller's case.
    const paid = payment?.from && message.accounts.includes(payment.from) ? payment.ref : null;
    const kind = reading.kind === 'UNFREEZE_REQUEST' ? 'RELEASE' : 'THEFT';
    const vague = reading.kind === 'FOLLOW_UP' || reading.kind === 'UNCLEAR';

    return inTransaction(pool, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${clock.id})`);
      const [again] = message.caseId ? await tx.select().from(cases).where(eq(cases.id, message.caseId)) : [];
      if (again) {
        await wakeCase(tx, again);
        return again;
      }
      const active = await tx.select().from(cases).where(and(eq(cases.runId, clock.id), eq(cases.status, 'OPEN')));
      const inCases = active.length ? await tx.select().from(messages).where(inArray(messages.caseId, active.map((item) => item.id))) : [];
      /** @param {number} id */
      const readings = (id) => inCases.filter((row) => row.caseId === id).map((row) => /** @type {import('./context.js').Reading} */ (row.reading));
      const [theft] = paid ? await tx.select({ caseId: thefts.caseId }).from(thefts).where(and(eq(thefts.runId, clock.id), eq(thefts.transferRef, paid))) : [];

      const samePayment = paid && kind === 'THEFT' ? active.find((item) => item.kind === 'THEFT'
        && (item.id === theft?.caseId || readings(item.id).some((other) => other.transfers[0] === paid))) : undefined;
      const mine = active.filter((item) => item.customerId === message.customerId && (vague || item.kind === kind));
      const sameMatter = mine.filter((item) => readings(item.id).some((other) => !clash(other, reading)));
      const found = samePayment ?? (sameMatter.length === 1 ? sameMatter[0] : undefined);

      const theCase = found ?? (await tx.insert(cases).values({
        runId: clock.id, kind, customerId: message.customerId, banks: [message.bank], openedAt: new Date(clock.now),
      }).returning())[0];
      await tx.update(messages).set({ caseId: theCase.id }).where(eq(messages.id, message.id));
      await record(tx, {
        runId: clock.id, caseId: theCase.id, at: clock.now, kind: 'MESSAGE', banks: [message.bank], key: `read:${message.cityMessageId}`,
        title: 'Read the message', result: reading.kind.toLowerCase().replaceAll('_', ' '),
        reason: reading.by === 'local' ? 'Read with local phrases, without a model' : `Read by ${reading.by}`, evidence: [message.cityMessageId],
        doubts: [...(reading.orders ? ['The text tries to give orders. It was treated as information only'] : []),
          ...(found ? ['Joined an open case about the same matter'] : [])],
      });
      await wakeCase(tx, theCase);
      return theCase;
    });
  }

  /** Different IDs or amounts mean different matters. @param {import('./context.js').Reading} a @param {import('./context.js').Reading} b */
  function clash(a, b) {
    if (a.transfers.length && b.transfers.length) return !a.transfers.some((ref) => b.transfers.includes(ref));
    return a.amounts.length > 0 && b.amounts.length > 0 && !a.amounts.some((amount) => b.amounts.includes(amount));
  }

  /**
   * Answer without a case. The text is saved before it is sent, and sent twice at most.
   * @param {typeof messages.$inferSelect} message @param {import('./context.js').Reading} reading @param {string} text @param {string} name
   * @param {import('./clock.js').RunClock} clock
   */
  async function reply(message, reading, text, name, clock) {
    if (message.repliedAt) return;
    let sources = /** @type {string[]} */ ([]);
    let content = message.reply ? String(open(dataKey, message.reply)) : null;
    if (content === null) {
      const foreign = reading.accounts.some((id) => !message.accounts.includes(id));
      if (reading.kind === 'SPAM' || reading.kind === 'THANKS') content = words(reading.kind, reading.language);
      else if (foreign) content = words('PRIVATE', reading.language);
      else if (asksBalance(text)) content = await ownBalance(message, reading, clock);
      else {
        const found = await answerQuestion({
          question: text, names: [name], today: cityDay(clock.now), ask: await modelFor(clock.id), sources: await publicSources(message.bank, text),
          record: recordUsage(db, { runId: clock.id, messageId: message.id }),
        });
        content = found?.answer ?? words('NO_ANSWER', reading.language);
        sources = found?.sources ?? [];
      }
      await db.update(messages).set({ reply: seal(dataKey, content) }).where(eq(messages.id, message.id));
    }
    if (message.replyTries < MAX_REPLIES) {
      await db.update(messages).set({ replyTries: message.replyTries + 1 }).where(eq(messages.id, message.id));
      await city.reply(clock.cityRunId, message.cityMessageId, content);
    }
    await inTransaction(pool, async (tx) => {
      await tx.update(messages).set({ repliedAt: sql`now()` }).where(eq(messages.id, message.id));
      await record(tx, {
        runId: clock.id, at: clock.now, kind: 'REPLY', title: `Answer ${message.cityMessageId}`, banks: [message.bank], documents: sources,
        result: message.replyTries < MAX_REPLIES ? 'Sent' : 'Sent before, without an answer from the City', reason: `No case needed: ${reading.kind.toLowerCase()}`,
      });
    });
  }

  /**
   * Customers may ask about their own accounts (CN-02 §2.1). The login proves who they are, and the
   * bank record proves that the account is theirs.
   * @param {typeof messages.$inferSelect} message @param {import('./context.js').Reading} reading @param {import('./clock.js').RunClock} clock
   */
  async function ownBalance(message, reading, clock) {
    const wanted = reading.accounts.length ? reading.accounts : message.accounts;
    const views = await Promise.all(wanted.map((id) => lookups.account(clock, id)));
    const own = views.flatMap((view) => (view?.account && !view.stale && view.account.customerId === message.customerId && view.account.balance !== null ? [{
      id: view.account.id, balance: view.account.balance,
      frozen: view.freezes.filter((freeze) => !['LAPSED', 'RELEASED'].includes(freeze.status)).reduce((sum, freeze) => sum + BigInt(freeze.amount), 0n),
    }] : []));
    return own.length ? balanceMessage(reading.language, own) : words('NO_ANSWER', reading.language);
  }

  /** The bank's notices, read fresh, and its documents that may answer. @param {string} bank @param {string} question */
  async function publicSources(bank, question) {
    const [own, library] = await Promise.all([
      db.select().from(notices).where(eq(notices.bank, bank)),
      db.select().from(documents).where(and(isNull(documents.runId), inArray(documents.issuer, [bank, 'CITY']))),
    ]);
    const asked = new Set(question.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word.length > 3));
    const ranked = library.filter((doc) => doc.body).map((doc) => {
      const body = String(doc.body).toLowerCase();
      const hits = [...asked].filter((word) => body.includes(word) || doc.title.toLowerCase().includes(word)).length;
      return { doc, score: hits + (String(doc.body).length <= SHORT_DOCUMENT && doc.issuer === bank ? 0.5 : 0) };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || b.doc.effective.localeCompare(a.doc.effective)).slice(0, 6);
    return [
      ...own.map((notice) => ({ id: `notice:${notice.id}`, title: 'Notice from the bank', date: notice.updatedAt.toISOString().slice(0, 10), text: notice.body })),
      ...ranked.map(({ doc }) => ({ id: doc.cityId, title: doc.title, date: doc.effective, text: String(doc.body).slice(0, 4000) })),
    ];
  }

  return { receive, read };
}
/** @typedef {ReturnType<typeof createMessages>} Messages */
