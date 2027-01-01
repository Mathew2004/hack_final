import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import { asksBalance } from '../ai/local.js';
import { answerQuestion, readText } from '../ai/read.js';
import { answerReport } from '../cases/report.js';
import { words } from '../cases/words.js';
import { open, seal } from '../crypto.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { llmCalls, reportMessages, reports, users } from '../db/schema.js';
import { recordUsage } from './journal.js';
import { cityDay, publicSources } from './sources.js';

const POLL_MS = 2000;
/** Longer than every model call for one answer together. */
const LEASE_SECONDS = 60;
/** After this many tries we answer without a model. */
const MODEL_TRIES = 2;
/** Anyone can sign up as a client, so all clients together share this for 24 hours. */
const DAY_BUDGET_USD = 0.5;

/**
 * Answers what clients write in our own portal, one message at a time so that the City's cases keep
 * the workers. It has no City client: a client's report can never act on money.
 * @param {{ pool: import('pg').Pool, dataKey: Buffer, askModel: import('../ai/openrouter.js').AskModel | null, log: import('../log.js').Log, pollMs?: number }} deps
 */
export function createClientDesk({ pool, dataKey, askModel, log, pollMs = POLL_MS }) {
  const db = orm(pool);

  /** @param {number} tries */
  async function model(tries) {
    if (!askModel || tries > MODEL_TRIES) return null;
    const [{ left }] = await db.select({ left: sql`coalesce(sum(${llmCalls.cost}), 0) < ${DAY_BUDGET_USD}` }).from(llmCalls)
      .where(sql`${llmCalls.reportId} is not null and ${llmCalls.at} > now() - interval '24 hours'`);
    return left ? askModel : null;
  }

  /** Take the oldest message that waits. A crash leaves the lease to expire. */
  async function claim() {
    const { rows: [taken] } = await db.execute(sql`
      update report_messages set tries = tries + 1, leased_until = now() + make_interval(secs => ${LEASE_SECONDS})
      where id = (select id from report_messages where from_client and answered_at is null and (leased_until is null or leased_until < now())
        order by id limit 1 for update skip locked)
      returning id`);
    if (!taken) return null;
    const [message] = await db.select({ id: reportMessages.id, reportId: reportMessages.reportId, content: reportMessages.content, tries: reportMessages.tries, bank: reports.bank, name: users.name })
      .from(reportMessages).innerJoin(reports, eq(reports.id, reportMessages.reportId)).innerJoin(users, eq(users.id, reports.userId))
      .where(eq(reportMessages.id, Number(taken.id)));
    return message;
  }

  /** @returns {Promise<boolean>} false when nothing waits */
  async function answerNext() {
    const message = await claim();
    if (!message) return false;
    const text = String(open(dataKey, message.content));
    const names = message.name ? [message.name] : [];
    const ask = await model(message.tries);
    const usage = recordUsage(db, { reportId: message.reportId });

    const reading = await readText({ text, names, ask, record: usage });
    await db.update(reportMessages).set({ reading }).where(eq(reportMessages.id, message.id));
    const written = await db.select({ reading: reportMessages.reading }).from(reportMessages)
      .where(and(eq(reportMessages.reportId, message.reportId), eq(reportMessages.fromClient, true), lte(reportMessages.id, message.id))).orderBy(asc(reportMessages.id));
    const readings = written.flatMap((row) => (row.reading ? [/** @type {import('../ai/read.js').Reading} */ (row.reading)] : []));

    let { text: answer, reason } = answerReport(readings, asksBalance(text));
    /** @type {string[]} */
    let documents = [];
    if (answer === null) {
      const found = await answerQuestion({ question: text, names, today: cityDay(Date.now()), sources: await publicSources(db, message.bank, text), ask, record: usage });
      answer = found?.answer ?? words('NO_ANSWER', reading.language);
      documents = found?.sources ?? [];
      reason += found ? ', answered from the bank\'s notices and documents' : ', and we found no confirmed answer';
    }
    const content = seal(dataKey, answer);

    await inTransaction(pool, async (tx) => {
      // Only the first finisher writes, so an expired lease never gives two answers.
      const [first] = await tx.update(reportMessages).set({ answeredAt: sql`now()` })
        .where(and(eq(reportMessages.id, message.id), isNull(reportMessages.answeredAt))).returning({ id: reportMessages.id });
      if (!first) return;
      await tx.insert(reportMessages).values({
        reportId: message.reportId, fromClient: false, content, reason: `${reason}. Read by ${reading.by}`, documents,
        doubts: ['Nobody checked that this person is a customer of the bank', ...(reading.orders ? ['The text tries to give orders. It was treated as information only'] : [])],
      });
    });
    return true;
  }

  let stopping = false;
  /** @type {Promise<void> | null} */
  let running = null;
  async function drain() {
    try {
      while (!stopping && await answerNext());
    } catch {
      log({ event: 'report_failed' });
    }
  }
  const timer = setInterval(() => {
    running ??= drain().finally(() => { running = null; });
  }, pollMs);

  return {
    answerNext,
    async stop() {
      stopping = true;
      clearInterval(timer);
      await running;
    },
  };
}
