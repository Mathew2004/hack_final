import { and, eq, inArray, isNull } from 'drizzle-orm';
import { documents, notices } from '../db/schema.js';

const SHORT_DOCUMENT = 1300;

/** Such as "Friday 2027-01-01". The city is at UTC+6. @param {number} now */
export function cityDay(now) {
  const local = new Date(now + 6 * 3600 * 1000);
  return `${local.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })} ${local.toISOString().slice(0, 10)}`;
}

/** The bank's notices, read fresh, and its documents that may answer. @param {import('../db/drizzle.js').Db} db @param {string} bank @param {string} question */
export async function publicSources(db, bank, question) {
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
