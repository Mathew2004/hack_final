import assert from 'node:assert/strict';
import test from 'node:test';
import { answerReport } from '../src/cases/report.js';

/** @param {any} values @returns {import('../src/cases/report.js').Reading} */
const reading = (values) => ({ kind: 'UNCLEAR', language: 'en', by: 'local', lost: [], amounts: [], transfers: [], accounts: [], otherAccount: null, orders: false, victim: 'SELF', ...values });

test('a theft report never promises a freeze, and asks for the ID only when it is missing', () => {
  const without = answerReport([reading({ kind: 'DECEIVED' })], false);
  assert.match(String(without.text), /cannot freeze money.*transaction ID/);
  const added = answerReport([reading({ kind: 'DECEIVED' }), reading({ kind: 'FOLLOW_UP', transfers: ['TX-1'] })], false);
  assert.doesNotMatch(String(added.text), /transaction ID/);
  assert.match(added.reason, /adds to what the client wrote before/);
  // A bare ID looks English. The answer stays in the language of the story.
  const bangla = answerReport([reading({ kind: 'DECEIVED', language: 'bn' }), reading({ transfers: ['TX-1'] })], false);
  assert.match(String(bangla.text), /রিপোর্ট/);
});

test('account questions are refused, and only general ones go to the bank\'s papers', () => {
  assert.match(String(answerReport([reading({ kind: 'QUESTION' })], true).text), /cannot show balances/);
  assert.match(String(answerReport([reading({ kind: 'QUESTION', accounts: ['BC-1001'] })], false).text), /cannot show balances/);
  assert.equal(answerReport([reading({ kind: 'QUESTION' })], false).text, null);
});

test('every kind gets an answer', () => {
  for (const kind of ['UNFREEZE_REQUEST', 'PURCHASE_DISPUTE', 'OWN_MISTAKE', 'WITHDRAWN', 'THANKS', 'SPAM', 'UNCLEAR', 'FOLLOW_UP']) {
    for (const language of ['en', 'bn', 'banglish']) assert.ok(answerReport([reading({ kind, language })], false).text, kind);
  }
});
