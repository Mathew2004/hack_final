// Measures how well a model turns bank documents into rules, against the ones a person checked.
// Usage: node --env-file=.env.dev server/eval/rules.js     (bank documents are public, no customer data)
import { createModelClient } from '../src/ai/openrouter.js';
import { readRules } from '../src/ai/rules.js';
import { createCityClient } from '../src/city/client.js';
import { readConfig, readModelKey } from '../src/config.js';
import { LIBRARY } from '../src/rules/library.js';
import { createFiles } from '../src/work/files.js';

const { city: settings } = readConfig();
const key = readModelKey();
if (!settings || !key) throw new Error('CITY_AND_MODEL_REQUIRED');
const city = createCityClient(settings);
const files = createFiles({ city });
const ask = createModelClient({ key });
const wanted = new Set(LIBRARY.map((rule) => rule.document));
const documents = (await city.readDocuments()).filter((item) => wanted.has(item.id));

/** @param {import('../src/rules/rule.js').Rule} rule */
const short = (rule) => `${rule.action} ${rule.minAmount}-${rule.maxAmount ?? ''} ${rule.proof.toSorted().join('+')} ${rule.minutes ?? 'permanent'} ${rule.channel ?? ''} ${rule.repeat}`;
let cost = 0;
await Promise.all(documents.map(async (item) => {
  const text = item.body ?? await files.readDocument(item.id) ?? '';
  const rules = await readRules({
    document: { id: item.id, effective: item.effective, text }, bank: item.issuer, ask, record: async (usage) => { cost += Number(usage.cost); },
  });
  const expected = LIBRARY.filter((rule) => rule.document === item.id && !rule.channel).map(short).toSorted();
  const got = (rules ?? []).map(short).toSorted();
  console.log(`\n${item.id}: ${rules === null ? 'refused by the checks' : JSON.stringify(got) === JSON.stringify(expected) ? 'same as the person' : 'different'}`);
  if (JSON.stringify(got) !== JSON.stringify(expected)) console.log(`  person: ${expected.join(' | ')}\n  model:  ${got.join(' | ')}`);
}));
console.log(`\ncost $${cost.toFixed(5)}`);
