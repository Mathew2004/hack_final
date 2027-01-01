import assert from 'node:assert/strict';
import test from 'node:test';
import { LIBRARY } from '../src/rules/library.js';
import { chooseFreezeRule, chooseRule, rulesInForce } from '../src/rules/rule.js';

const EVENING = Date.parse('2027-01-01T23:10:00+06:00');
const NIGHT = Date.parse('2027-01-01T23:30:00+06:00');
/** @param {string} bank @param {'FREEZE' | 'CONFIRM' | 'RELEASE'} [action] @param {number} [at] @param {import('../src/rules/rule.js').RunChanges} [changes] */
const inForce = (bank, action = 'FREEZE', at = EVENING, changes) => rulesInForce({ library: LIBRARY, bank, action, at, changes });
/** @param {string} bank @param {bigint} amount @param {Partial<Parameters<typeof chooseFreezeRule>[0]>} [fields] @returns {any} */
const choose = (bank, amount, fields = {}) => chooseFreezeRule({
  rules: inForce(bank), releaseRules: inForce(bank, 'RELEASE'), amount, short: false,
  available: { TRACE: ['TX-2'], ACCOUNT_CHECK: ['A-1'], STATEMENT: ['ST-1'] }, ...fields,
});

test('each bank gets its own document, evidence and limit', () => {
  const doel = choose('DOEL', 70000n);
  assert.deepEqual([doel.rule.document, doel.amount, doel.evidence], ['DW-C11', 50000n, ['TX-2']]);
  assert.deepEqual(choose('OHB', 300000n).evidence, ['TX-2', 'A-1']);
  assert.deepEqual(choose('SKY', 300000n).evidence, ['TX-2', 'ST-1']);
  assert.equal(choose('SKY', 1000n, { available: { TRACE: ['TX-2'] } }).refused, 'The bank\'s rule needs proof we do not have: STATEMENT');
});

test('no rule comes from an issuer without authority or from a replaced document', () => {
  const used = new Set(LIBRARY.map((rule) => rule.document));
  for (const old of ['FC-02', 'BC-M03', 'NB-M02', 'NB-C09']) assert.equal(used.has(old), false);
  assert.ok(LIBRARY.filter((rule) => rule.document === 'DW-M02').every((rule) => rule.action === 'RELEASE'));
});

test('the night desk opens at 23:30, not before', () => {
  assert.equal(inForce('OHB')[0].channel, null);
  assert.deepEqual(inForce('OHB', 'FREEZE', NIGHT).map((rule) => rule.channel), ['NIGHT']);
  assert.equal(inForce('OHB', 'FREEZE', NIGHT - 60000)[0].channel, null);
});

test('Byte City Bank: approval above 100,000, and wait for it because one request is all we get', () => {
  assert.equal(choose('BCB', 100000n).amount, 100000n);
  assert.deepEqual(choose('BCB', 100001n, { coming: ['APPROVAL'] }).wait, ['APPROVAL']);
  // Approval refused: hold what the desk may freeze alone.
  assert.equal(choose('BCB', 150000n).amount, 100000n);
  const approved = choose('BCB', 150000n, { available: { TRACE: ['TX-2'], APPROVAL: ['AP-1'] } });
  assert.deepEqual([approved.amount, approved.evidence], [150000n, ['TX-2', 'AP-1']]);
});

test('Neon: permanent when the proof is there, temporary until the police report comes', () => {
  assert.deepEqual([choose('NEON', 20000n).rule.document, choose('NEON', 20000n).rule.minutes], ['NB-M03', null]);
  const large = choose('NEON', 60000n);
  assert.deepEqual([large.rule.document, large.rule.minutes, large.amount], ['NB-C14', 30, 60000n]);
  const report = choose('NEON', 60000n, { available: { TRACE: ['TX-2'], STATEMENT: ['ST-1'], POLICE_REPORT: ['F-1'] } });
  assert.deepEqual([report.rule.document, report.evidence], ['NB-M03', ['TX-2', 'F-1']]);
  const confirm = (/** @type {bigint} */ amount, /** @type {object} */ available) => chooseRule({ rules: inForce('NEON', 'CONFIRM'), amount, available });
  assert.deepEqual(confirm(25000n, { TRACE: ['TX-2'] })?.missing, []);
  assert.deepEqual(confirm(25001n, { TRACE: ['TX-2'] })?.missing, ['POLICE_REPORT']);
});

test('a lower limit for new requests does not stop us from confirming a larger freeze that stands', () => {
  const rule = { .../** @type {any} */ (LIBRARY.find((item) => item.document === 'DW-C11')), document: 'DW-C99', maxAmount: 40000 };
  const choice = chooseRule({ rules: [rule], amount: 50000n, available: { TRACE: ['TX-2'] } });
  assert.deepEqual([choice?.rule.document, choice?.missing], ['DW-C99', []]);
  assert.equal(chooseRule({ rules: [], amount: 50000n, available: {} }), null);
});

test('one sign: only a hold that ends by itself or that we can undo with our own records', () => {
  // A small permanent freeze would need the owner's statement to undo, so the temporary one is used.
  assert.equal(choose('NEON', 20000n, { short: true }).rule.document, 'NB-C14');
  assert.equal(choose('NEON', 60000n, { short: true }).rule.minutes, 30);
  assert.equal(choose('OHB', 60000n, { short: true }).rule.document, 'OH-M05');
  assert.match(choose('DOEL', 60000n, { short: true }).refused, /One sign is not enough/);
  assert.match(choose('SKY', 60000n, { short: true }).refused, /One sign is not enough/);
});

test('check 7: a change belongs to its run, and the withdrawn document stops at once', () => {
  const added = { ...LIBRARY.find((rule) => rule.document === 'DW-C11'), document: 'DW-C99', maxAmount: 20000, effective: '2027-01-01' };
  const changes = { withdrawn: ['DW-C11'], added: [/** @type {any} */ (added)] };
  assert.deepEqual(inForce('DOEL', 'FREEZE', EVENING, changes).map((rule) => rule.document), ['DW-C99']);
  assert.deepEqual(inForce('DOEL').map((rule) => rule.document), ['DW-C11']);
  const future = { withdrawn: [], added: [/** @type {any} */ ({ ...added, effective: '2027-01-02' })] };
  assert.deepEqual(inForce('DOEL', 'FREEZE', EVENING, future).map((rule) => rule.document), ['DW-C11']);
});
