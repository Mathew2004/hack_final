import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { open } from '../crypto.js';
import { orm } from '../db/drizzle.js';
import { actions, banks, cases, documents, holds, jobs, llmCalls, messages, notices, runs, statements, steps, thefts, users } from '../db/schema.js';

/**
 * Everything the portal shows. The bank always comes from the session, never from the request, and
 * each query for an officer names it. Nothing here can change a case (AGENTS.md, rule 11).
 * @typedef {import('./auth.js').Viewer} Viewer
 */

const PREFIX = /** @type {Record<string, string>} */ ({ BCB: 'BC', DOEL: 'DW', NEON: 'NB', OHB: 'OH', SKY: 'SK' });
const PAGE = 100;

/**
 * Another bank's account as its bank and last two characters. The admin and the own bank see all of it.
 * Every text is checked by itself, wherever it stands in the answer.
 * @template T @param {Viewer} viewer @param {T} value @returns {T}
 */
export function mask(viewer, value) {
  if (viewer.role === 'ADMIN') return value;
  const own = PREFIX[String(viewer.bank)];
  /** @param {unknown} item @returns {unknown} */
  const hide = (item) => {
    if (typeof item === 'string') {
      return item.replace(/(?<![A-Z])(BC|DW|NB|OH|SK)-(\d+)/gu, (whole, prefix, digits) => (prefix === own ? whole : `${prefix}-••${digits.slice(-2)}`));
    }
    if (Array.isArray(item)) return item.map(hide);
    if (item === null || typeof item !== 'object' || item instanceof Date) return item;
    return Object.fromEntries(Object.entries(item).map(([name, inner]) => [name, hide(inner)]));
  };
  return /** @type {T} */ (hide(value));
}

/** @param {{ pool: import('pg').Pool, dataKey?: Buffer }} deps */
export function createQueries({ pool, dataKey }) {
  const db = orm(pool);
  /** @param {Buffer | null} sealed */
  const text = (sealed) => (sealed && dataKey ? open(dataKey, sealed) : null);
  /** Cases that concern this viewer. @param {Viewer} viewer */
  const mine = (viewer) => (viewer.role === 'ADMIN' ? sql`true` : sql`${viewer.bank} = any(${cases.banks})`);

  // Table names are written out inside these subqueries, because Drizzle leaves them away in a plain select.
  const cost = sql`(select coalesce(sum(${llmCalls.cost}), 0) from ${llmCalls} where ${llmCalls.caseId} = ${cases.id})`.mapWith(String);
  const row = {
    id: cases.id, run: runs.cityRunId, runId: cases.runId, cityCaseId: cases.cityCaseId, kind: cases.kind, status: cases.status, outcome: cases.outcome,
    unsure: cases.unsure, urgentAt: cases.urgentAt, openedAt: cases.openedAt, closedAt: cases.closedAt, banks: cases.banks, summary: cases.summary, cost,
  };

  /**
   * What one viewer may see of a summary. The totals belong to the victim's bank. Another bank sees
   * its own accounts only, and an unknown total stays empty instead of being guessed.
   * @param {Viewer} viewer @param {{ banks: string[], summary: unknown }} item
   */
  function summaryFor(viewer, item) {
    const summary = /** @type {any} */ (item.summary) ?? {};
    const full = viewer.role === 'ADMIN' || item.banks[0] === viewer.bank;
    const own = (/** @type {string | null} */ id) => full || Boolean(id?.startsWith(`${PREFIX[String(viewer.bank)]}-`));
    return {
      figures: full ? summary.figures ?? null : null, reason: full ? summary.reason ?? null : null,
      accounts: (summary.accounts ?? []).filter((/** @type {any} */ account) => own(account.id)),
      moves: (summary.moves ?? []).filter((/** @type {any} */ move) => own(move.from) || own(move.to)),
    };
  }

  return {
    /** Urgent and unsure first. @param {Viewer} viewer @param {{ unsure?: boolean, open?: boolean }} filter */
    async cases(viewer, { unsure, open: active }) {
      const rows = await db.select(row).from(cases).innerJoin(runs, eq(runs.id, cases.runId)).where(and(
        mine(viewer), unsure ? eq(cases.unsure, true) : undefined, active ? sql`${cases.status} <> 'CLOSED'` : undefined,
      )).orderBy(sql`${cases.status} = 'CLOSED'`, sql`${cases.urgentAt} asc nulls last`, desc(cases.id)).limit(PAGE);
      return mask(viewer, rows.map((item) => {
        const { figures } = summaryFor(viewer, item);
        const { summary: _summary, ...rest } = item;
        return { ...rest, figures };
      }));
    },

    /** One case, or null when it does not exist or is not theirs. Both look the same. @param {Viewer} viewer @param {number} id */
    async case(viewer, id) {
      const [item] = await db.select({ ...row, messageToCaller: cases.messageToCaller, reportToBank: cases.reportToBank }).from(cases)
        .innerJoin(runs, eq(runs.id, cases.runId)).where(and(eq(cases.id, id), mine(viewer)));
      if (!item) return null;
      const full = viewer.role === 'ADMIN' || item.banks[0] === viewer.bank;
      const own = sql`${viewer.bank} = any(${steps.banks})`;
      const [timeline, freezes, written, answers, linked] = await Promise.all([
        db.select().from(steps).where(and(eq(steps.caseId, id), viewer.role === 'ADMIN' ? undefined : own)).orderBy(asc(steps.id)),
        db.select().from(holds).where(and(eq(holds.caseId, id), viewer.role === 'ADMIN' || full ? undefined : sql`${holds.accountId} like ${`${PREFIX[String(viewer.bank)]}-%`}`)),
        // A caller's words go to their own bank only.
        db.select().from(messages).where(and(eq(messages.caseId, id), viewer.role === 'ADMIN' ? undefined : eq(messages.bank, String(viewer.bank)))).orderBy(asc(messages.id)),
        full ? db.select().from(statements).where(eq(statements.caseId, id)).orderBy(asc(statements.id)) : [],
        this.linked(viewer, id),
      ]);
      const { summary: _summary, messageToCaller, reportToBank, ...rest } = item;
      return mask(viewer, {
        ...rest, ...summaryFor(viewer, item), linked,
        messageToCaller: full ? text(messageToCaller) : null, reportToBank: full ? text(reportToBank) : null,
        // The closing step names the whole loss and everybody's evidence. Other banks learn only that it closed.
        steps: timeline.map(({ banks: _banks, key: _key, runId: _run, ...step }) =>
          (step.kind === 'CLOSE' && !full ? { ...step, reason: null, evidence: [], documents: [] } : step)),
        freezes: freezes.map((hold) => ({
          id: hold.id, freezeId: hold.freezeId, accountId: hold.accountId, amount: String(hold.amount), permanent: hold.permanent, status: hold.status,
          basis: hold.basis, expiresAt: hold.expiresAt,
        })),
        messages: written.map((message) => ({
          id: message.cityMessageId, bank: message.bank, at: message.cityAt, accounts: message.accounts, reading: message.reading, .../** @type {object} */ (text(message.content)),
        })),
        statements: answers.map((answer) => ({ id: answer.evidenceId, info: answer.info, at: answer.cityAt, files: answer.fileIds, text: /** @type {any} */ (text(answer.content))?.text ?? null })),
      });
    },

    /**
     * Other credible thefts whose money reached the same account, when that account has a sign of its
     * own. An officer sees a link only when both cases concern their bank.
     * @param {Viewer} viewer @param {number} id
     */
    async linked(viewer, id) {
      const own = await db.select({ trail: thefts.trail, runId: thefts.runId }).from(thefts).where(and(eq(thefts.caseId, id), eq(thefts.credible, true)));
      if (!own.length) return [];
      const [{ summary }] = await db.select({ summary: cases.summary }).from(cases).where(eq(cases.id, id));
      const suspects = new Set((/** @type {any} */ (summary)?.accounts ?? []).filter((/** @type {any} */ account) => account.signs.length).map((/** @type {any} */ account) => account.id));
      const others = await db.select({ caseId: thefts.caseId, trail: thefts.trail, cityCaseId: cases.cityCaseId }).from(thefts).innerJoin(cases, eq(cases.id, thefts.caseId))
        .where(and(eq(thefts.runId, own[0].runId), eq(thefts.credible, true), sql`${thefts.caseId} <> ${id}`, mine(viewer)));
      return others.map((other) => ({ id: other.caseId, cityCaseId: other.cityCaseId, accounts: other.trail.filter((account) => suspects.has(account) && own.some((theft) => theft.trail.includes(account))) }))
        .filter((other) => other.accounts.length);
    },

    /** @param {Viewer} viewer */
    async freezes(viewer) {
      const prefix = `${PREFIX[String(viewer.bank)]}-%`;
      const rows = await db.select({ hold: holds, run: runs.cityRunId }).from(holds).innerJoin(runs, eq(runs.id, holds.runId)).leftJoin(cases, eq(cases.id, holds.caseId))
        .where(viewer.role === 'ADMIN' ? undefined : or(sql`${holds.accountId} like ${prefix}`, sql`${cases.banks}[1] = ${viewer.bank}`)).orderBy(desc(holds.id)).limit(PAGE);
      return mask(viewer, rows.map(({ hold, run }) => ({ ...hold, run, amount: String(hold.amount) })));
    },

    /** Bank papers, and papers from the City office. They are read-only. @param {Viewer} viewer */
    documents: (viewer) => db.select({
      id: documents.id, cityId: documents.cityId, issuer: documents.issuer, title: documents.title, effective: documents.effective, run: runs.cityRunId, body: documents.body,
    }).from(documents).leftJoin(runs, eq(runs.id, documents.runId))
      .where(viewer.role === 'ADMIN' ? undefined : inArray(documents.issuer, [String(viewer.bank), 'CITY'])).orderBy(desc(documents.effective)),

    /** @param {string} bank */
    notices: (bank) => db.select().from(notices).where(eq(notices.bank, bank)).orderBy(desc(notices.updatedAt)),
    /** @param {string} bank @param {string} body */
    addNotice: async (bank, body) => (await db.insert(notices).values({ bank, body }).returning())[0],
    /** @param {string} bank @param {number} id @param {string} body */
    changeNotice: async (bank, id, body) => (await db.update(notices).set({ body, updatedAt: sql`now()` }).where(and(eq(notices.id, id), eq(notices.bank, bank))).returning())[0],
    /** @param {string} bank @param {number} id */
    removeNotice: async (bank, id) => (await db.delete(notices).where(and(eq(notices.id, id), eq(notices.bank, bank))).returning({ id: notices.id }))[0],

    /** For the admin only. */
    async overview() {
      const [spending, work, unknown, latest] = await Promise.all([
        db.select({ run: runs.cityRunId, task: llmCalls.task, model: llmCalls.model, calls: sql`count(*)`.mapWith(Number), failed: sql`count(*) filter (where not ${llmCalls.ok})`.mapWith(Number), cost: sql`sum(${llmCalls.cost})`.mapWith(String) })
          .from(llmCalls).leftJoin(runs, eq(runs.id, llmCalls.runId)).groupBy(runs.id, runs.cityRunId, llmCalls.task, llmCalls.model).orderBy(sql`${runs.id} desc nulls last`),
        db.select({ id: jobs.id, run: runs.cityRunId, kind: jobs.kind, status: jobs.status, error: jobs.error, attempts: jobs.attempts, caseId: jobs.caseId, at: jobs.createdAt })
          .from(jobs).innerJoin(runs, eq(runs.id, jobs.runId)).where(or(eq(jobs.status, 'FAILED'), and(sql`${jobs.error} is not null`, eq(jobs.status, 'READY')))).orderBy(desc(jobs.id)).limit(PAGE),
        db.select({ id: actions.id, run: runs.cityRunId, type: actions.type, status: actions.status, caseId: actions.caseId, tries: actions.tries, reason: sql`${actions.result}->>'reason'`.mapWith(String) })
          .from(actions).innerJoin(runs, eq(runs.id, actions.runId)).where(inArray(actions.status, ['UNKNOWN', 'REJECTED', 'CANCELLED'])).orderBy(desc(actions.id)).limit(PAGE),
        db.select({ id: runs.id, run: runs.cityRunId, instance: runs.instance, status: runs.status, startsAt: runs.startsAt, endsAt: runs.endsAt,
          cases: sql`(select count(*) from cases c where c.run_id = runs.id)`.mapWith(Number), open: sql`(select count(*) from cases c where c.run_id = runs.id and c.status <> 'CLOSED')`.mapWith(Number) })
          .from(runs).orderBy(desc(runs.id)).limit(20),
      ]);
      const [{ total }] = await db.select({ total: sql`coalesce(sum(${llmCalls.cost}), 0)`.mapWith(String) }).from(llmCalls);
      return { totalCost: total, spending, problems: work, actions: unknown, runs: latest };
    },
    /** Steps that belong to a run and not to a case, such as replies and rule changes. @param {Viewer} viewer */
    async activity(viewer) {
      const rows = await db.select({ step: steps, run: runs.cityRunId }).from(steps).innerJoin(runs, eq(runs.id, steps.runId))
        .where(and(isNull(steps.caseId), viewer.role === 'ADMIN' ? undefined : sql`${viewer.bank} = any(${steps.banks})`)).orderBy(desc(steps.id)).limit(PAGE);
      return mask(viewer, rows.map(({ step: { banks: _banks, key: _key, ...step }, run }) => ({ ...step, run })));
    },
    async people() {
      const [all, officers, clients] = await Promise.all([
        db.select({ id: banks.id, name: banks.name, status: banks.status, cases: sql`(select count(*) from cases c where banks.id = any(c.banks))`.mapWith(Number) }).from(banks).orderBy(asc(banks.id)),
        db.select({ id: users.id, email: users.email, bank: users.bank, status: users.status, createdAt: users.createdAt }).from(users).where(eq(users.role, 'OFFICER')).orderBy(desc(users.id)),
        db.select({ id: users.id, email: users.email, name: users.name, bank: users.bank, status: users.status }).from(users).where(eq(users.role, 'CLIENT')).orderBy(desc(users.id)).limit(PAGE),
      ]);
      return { banks: all, officers, clients };
    },
    /** Opens or closes a portal and nothing else. The cases go on. @param {string} id @param {'APPROVED' | 'SUSPENDED'} status */
    setBank: async (id, status) => (await db.update(banks).set({ status }).where(eq(banks.id, id)).returning({ id: banks.id, status: banks.status }))[0],
    /** @param {number} id @param {'APPROVED' | 'SUSPENDED'} status */
    setOfficer: async (id, status) => (await db.update(users).set({ status }).where(and(eq(users.id, id), eq(users.role, 'OFFICER'))).returning({ id: users.id, status: users.status }))[0],
    /** @param {number} id @param {'APPROVED' | 'SUSPENDED'} status */
    setClient: async (id, status) => (await db.update(users).set({ status }).where(and(eq(users.id, id), eq(users.role, 'CLIENT'))).returning({ id: users.id, status: users.status }))[0],
    bankNames: () => db.select({ id: banks.id, name: banks.name }).from(banks).orderBy(asc(banks.id)),
    /** The five banks of the city, before anyone signs up. */
    async ensureBanks() {
      await db.insert(banks).values([
        { id: 'BCB', name: 'Byte City Bank' }, { id: 'DOEL', name: 'Doel Wallet' }, { id: 'NEON', name: 'Neon Bank' }, { id: 'OHB', name: 'Old Harbour Bank' }, { id: 'SKY', name: 'Skyline Bank' },
      ]).onConflictDoNothing();
    },
  };
}
/** @typedef {ReturnType<typeof createQueries>} Queries */
