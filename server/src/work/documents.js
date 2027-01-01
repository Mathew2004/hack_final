import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { CityError } from '../city/client.js';
import { fingerprint } from '../crypto.js';
import { orm } from '../db/drizzle.js';
import { documents } from '../db/schema.js';
import { ISSUERS } from '../rules/rule.js';
import { createFiles } from './files.js';

/**
 * Save the bank documents once, with the text of each PDF. They are the same on both City servers,
 * so later starts find everything in place.
 * @param {{ pool: import('pg').Pool, city: import('../city/client.js').CityClient, dataKey: Buffer }} deps
 */
export async function importLibrary({ pool, city, dataKey }) {
  const db = orm(pool);
  const files = createFiles({ city });
  const done = new Set((await db.select({ hash: documents.hash }).from(documents).where(and(isNull(documents.runId), isNotNull(documents.body)))).map((row) => row.hash));
  // Short notices answer most questions, and a PDF takes time to read. So text comes first.
  const all = (await city.readDocuments()).toSorted((a, b) => Number(a.body === null) - Number(b.body === null));
  for (const document of all) {
    const hash = fingerprint(dataKey, document);
    // Only these offices issue rules (CN-01 §1). A paper from anyone else is not shown as one.
    if (done.has(hash) || !ISSUERS.includes(document.issuer)) continue;
    const body = document.body ?? await files.readDocument(document.id).catch((error) => {
      if (error instanceof CityError) return null;
      throw error;
    });
    const values = {
      issuer: document.issuer, title: document.title, issued: document.issued, effective: document.effective, replaces: document.replaces, body, hash,
    };
    await db.insert(documents).values({ runId: null, cityId: document.id, ...values })
      .onConflictDoUpdate({ target: [documents.runId, documents.cityId], set: values });
  }
  return db.$count(documents, eq(documents.hash, documents.hash));
}
