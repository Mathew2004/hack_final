// Saves the real bank documents through the official API, so the fake City enforces the real rules.
// Usage: CITY_KEY=... node server/fake-city/fetch-library.js
import { mkdirSync, writeFileSync } from 'node:fs';

const city = process.env.CITY_URL ?? 'http://localhost:12027';
const headers = { authorization: `Bearer ${process.env.CITY_KEY}` };
const folder = new URL('./.library/', import.meta.url);
mkdirSync(folder, { recursive: true });

/** @param {string} path */
async function get(path) {
  for (;;) {
    const answer = await fetch(city + path, { headers });
    if (answer.ok) return answer;
    if (answer.status !== 429) throw new Error(`${path}: HTTP ${answer.status}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

const documents = [];
/** @type {string | null} */
let next = '/v1/documents?limit=50';
while (next) {
  const page = /** @type {any} */ (await (await get(next)).json());
  documents.push(...page.documents);
  next = page.next;
}
for (const document of documents.filter((one) => one.attachment)) {
  writeFileSync(new URL(`${document.id}.pdf`, folder), Buffer.from(await (await get(document.attachment.url)).arrayBuffer()));
}
writeFileSync(new URL('documents.json', folder), JSON.stringify(documents, null, 1));
console.log(`${documents.length} documents, ${documents.filter((one) => one.attachment).length} as PDF`);
