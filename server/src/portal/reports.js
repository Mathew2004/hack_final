import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { open, seal } from '../crypto.js';
import { inTransaction, orm } from '../db/drizzle.js';
import { llmCalls, reportMessages, reports, users } from '../db/schema.js';
import { mask } from './queries.js';

const PAGE = 100;

/**
 * Reports that clients write in our own portal. They never reach the City, so nothing here can
 * start, change or close a case. The worker writes the answers (work/clients.js).
 * @typedef {import('./auth.js').Viewer} Viewer
 * @param {{ pool: import('pg').Pool, dataKey: Buffer }} deps
 */
export function createReports({ pool, dataKey }) {
  const db = orm(pool);
  /** A client reads their own, an officer reads their bank's. @param {Viewer} viewer */
  const mine = (viewer) => (viewer.role === 'ADMIN' ? sql`true`
    : viewer.role === 'OFFICER' ? eq(reports.bank, String(viewer.bank)) : eq(reports.userId, viewer.id));
  // Table names are written out here for the same reason as in queries.js.
  const waiting = sql`exists (select 1 from report_messages m where m.report_id = reports.id and m.from_client and m.answered_at is null)`.mapWith(Boolean);
  const row = { id: reports.id, title: reports.title, bank: reports.bank, client: users.name, createdAt: reports.createdAt, waiting };
  /** A client wrote their own text, so only the staff view is masked. @template T @param {Viewer} viewer @param {T} value */
  const show = (viewer, value) => (viewer.role === 'CLIENT' ? value : mask(viewer, value));

  return {
    /** @param {Viewer} viewer */
    async list(viewer) {
      const rows = await db.select(row).from(reports).innerJoin(users, eq(users.id, reports.userId)).where(mine(viewer)).orderBy(desc(reports.id)).limit(PAGE);
      return show(viewer, rows.map((item) => ({ ...item, title: String(open(dataKey, item.title)) })));
    },

    /** One report, or null when it does not exist or is not theirs. Both look the same. @param {Viewer} viewer @param {number} id */
    async one(viewer, id) {
      const [item] = await db.select(row).from(reports).innerJoin(users, eq(users.id, reports.userId)).where(and(eq(reports.id, id), mine(viewer)));
      if (!item) return null;
      const staff = viewer.role !== 'CLIENT';
      const [written, [{ cost }]] = await Promise.all([
        db.select().from(reportMessages).where(eq(reportMessages.reportId, id)).orderBy(asc(reportMessages.id)),
        db.select({ cost: sql`coalesce(sum(${llmCalls.cost}), 0)`.mapWith(String) }).from(llmCalls).where(eq(llmCalls.reportId, id)),
      ]);
      return show(viewer, {
        ...item, title: String(open(dataKey, item.title)), ...(staff ? { cost } : {}),
        messages: written.map((message) => ({
          id: message.id, fromClient: message.fromClient, at: message.createdAt, text: String(open(dataKey, message.content)),
          ...(staff ? { reason: message.reason, documents: message.documents, doubts: message.doubts } : {}),
        })),
      });
    },

    /** Saved before we answer. The same key opens one report. @param {Viewer} viewer @param {{ title: string, text: string, key: string }} form */
    open: (viewer, { title, text, key }) => inTransaction(pool, async (tx) => {
      const [saved] = await tx.insert(reports).values({ userId: viewer.id, bank: String(viewer.bank), title: seal(dataKey, title), key })
        .onConflictDoNothing().returning({ id: reports.id });
      if (!saved) return (await tx.select({ id: reports.id }).from(reports).where(and(eq(reports.userId, viewer.id), eq(reports.key, key))))[0];
      await tx.insert(reportMessages).values({ reportId: saved.id, fromClient: true, content: seal(dataKey, text), key });
      return saved;
    }),

    /** @param {Viewer} viewer @param {number} id @param {{ text: string, key: string }} form */
    async add(viewer, id, { text, key }) {
      const [own] = await db.select({ id: reports.id }).from(reports).where(and(eq(reports.id, id), eq(reports.userId, viewer.id)));
      if (!own) return null;
      await db.insert(reportMessages).values({ reportId: id, fromClient: true, content: seal(dataKey, text), key }).onConflictDoNothing();
      return own;
    },
  };
}
/** @typedef {ReturnType<typeof createReports>} Reports */
