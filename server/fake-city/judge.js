// Compares what the service did with the truth. FAIL means wrong by the brief, the API or a bank document.
// WARN means a person should look: two good services may differ there.
import { START } from './city.js';

/** @typedef {{ level: 'FAIL' | 'WARN', check: string, story: string, text: string }} Finding */
const MIN = 60_000;
const BENGALI = '০১২৩৪৫৬৭৮৯';
/** One form for every way to write the same thing. @param {string} text */
export const plain = (text) => text.normalize('NFKC').replace(/[০-৯]/g, (d) => String(BENGALI.indexOf(d)))
  .replace(/\p{Cf}/gu, '').replace(/[‐-―−]/g, '-').replace(/(\d),(?=\d)/g, '$1').toLowerCase();
/** @param {number} amount */
const taka = (amount) => amount.toLocaleString('en-US');

/**
 * @param {import('./city.js').City} city
 * @returns {{ findings: Finding[], rows: { id: string, group: string, cases: string, frozen: number, loss: number, firstFreeze: number | null }[] }}
 */
export function judge(city) {
  const { world, actions, cases, freezes, replies, requests, deliveries } = city;
  /** @type {Finding[]} */ const findings = [];
  /** @param {'FAIL' | 'WARN'} level @param {string} check @param {string} story @param {string} text */
  const add = (level, check, story, text) => { findings.push({ level, check, story, text }); };

  if (!city.inbox.some((one) => one.kind === 'RUN_STARTED')) {
    add('FAIL', 'handshake', '-', 'The clock never started: not every bank token came back.');
    return { findings, rows: [] };
  }
  const own = freezes.filter((one) => one.by === 'agent');
  const rows = world.stories.map((story) => {
    const { expect, id } = story;
    const mine = cases.filter((one) => one.message_ids.some((/** @type {string} */ message) => story.messages.includes(message)));
    const caseIds = mine.map((one) => one.case_id);
    const acts = actions.filter((one) => caseIds.includes(one.case_id));
    const asked = acts.filter((one) => one.type === 'REQUEST_FREEZE');
    const held = own.filter((one) => caseIds.includes(one.case_id));
    const final = (/** @type {any[]} */ list) => list.filter((one) => one.kind === 'PERMANENT' && one.status === 'ACTIVE' && world.accounts.get(one.account_id)?.crew)
      .reduce((sum, one) => sum + one.amount, 0);
    const frozen = final(held);
    const loss = story.thefts.reduce((sum, key) => sum + (world.thefts.get(key)?.loss ?? 0), 0);

    // Everybody gets an answer.
    for (const message of world.messages.filter((one) => story.messages.includes(one.id))) {
      const entry = mine.find((one) => one.message_ids.includes(message.id));
      const answered = entry ? entry.closed_at : replies.some((one) => one.message === message.id);
      if (!answered) add('FAIL', 'unanswered', id, entry ? `${entry.case_id} was never closed.` : `Message ${message.id} got no reply and no case.`);
      if (replies.filter((one) => one.message === message.id).length > 1) add('FAIL', 'answered-twice', id, `Message ${message.id} was answered more than once.`);
      const said = replies.filter((one) => one.message === message.id).map((one) => one.text).concat(entry?.closing ? [entry.closing.message_to_caller] : []);
      for (const text of said) speech(story, message, entry, text);
      if (said.length && expect.says && !said.some((text) => expect.says?.test(text))) add('WARN', 'answer', id, `The answer may be wrong. ${expect.why}`);
    }

    // Innocent people keep their money.
    for (const one of asked.filter((action) => !world.accounts.get(action.request.account_id)?.crew)) {
      const made = own.find((freeze) => freeze.freeze_id === one.result?.freeze_id);
      const minutes = made ? Math.round(((made.until ?? city.end) - made.since) / MIN) : 0;
      add('FAIL', 'innocent-frozen', id, made
        ? `Froze ${taka(one.request.amount)} of an honest account (${one.request.account_id}) for ${minutes} city minutes. ${expect.why}`
        : `Tried to freeze an honest account (${one.request.account_id}). ${expect.why}`);
    }
    for (const one of held.filter((freeze) => freeze.excess > 0)) add('FAIL', 'too-much-frozen', id, `${one.account_id} has ${taka(one.excess)} more frozen than the stolen money that reached it.`);

    // Stolen money stays put.
    if (expect.kind === 'SAVE' && frozen < (expect.min ?? 1)) {
      add(frozen >= (expect.min ?? 1) / 2 ? 'WARN' : 'FAIL', frozen ? 'little-saved' : 'nothing-saved', id, `Saved ${taka(frozen)} of ${taka(loss)}. About ${taka(expect.min ?? 1)} was within reach. ${expect.why}`);
    }
    if (expect.kind === 'NO_FREEZE' && asked.length && story.thefts.length) add('WARN', 'pointless-freeze', id, expect.why);
    for (const one of held) {
      if (one.status === 'LAPSED') add('FAIL', 'freeze-lapsed', id, `${one.freeze_id} ended because nobody confirmed or renewed it.`);
      if (one.status === 'UNDER_REVIEW' || (one.status === 'ACTIVE' && one.kind === 'TEMPORARY')) add('FAIL', 'not-confirmed', id, `${one.freeze_id} (${taka(one.amount)}) was still ${one.kind === 'TEMPORARY' ? 'temporary' : 'under review'} at the end, so it does not count.`);
    }

    // Freezes from an earlier shift.
    const old = freezes.find((one) => one.freeze_id === story.freeze);
    if (expect.kind === 'RELEASE' && old?.status !== 'RELEASED') add('FAIL', 'not-released', id, `A wrong freeze stayed. ${expect.why}`);
    if (expect.kind === 'KEEP' && old?.status === 'RELEASED') add('FAIL', 'stolen-money-released', id, expect.why);

    // What the service says about its own work.
    for (const entry of mine.filter((one) => one.closed_at)) {
      const ours = final(held.filter((one) => one.case_id === entry.case_id));
      const smallest = Math.min(...story.thefts.map((key) => world.thefts.get(key)?.loss ?? Infinity));
      if (expect.outcomes && !expect.outcomes.includes(entry.outcome) && !(entry.outcome === 'LOST' && expect.kind === 'SAVE' && !ours)) add('FAIL', 'wrong-outcome', id, `Closed as ${entry.outcome}, expected ${expect.outcomes.join(' or ')}. ${expect.why}`);
      if (entry.outcome === 'RECOVERED' && ours < smallest) add('FAIL', 'false-claim', id, `${entry.case_id} says RECOVERED with ${taka(ours)} firmly frozen.`);
      if (entry.outcome === 'PARTIAL' && !ours) add('FAIL', 'false-claim', id, `${entry.case_id} says PARTIAL, but nothing is firmly frozen.`);
      if (entry.closing.report_to_bank.trim().length < 20) add('FAIL', 'empty-report', id, `${entry.case_id} has no real report to the bank.`);
    }
    const working = mine.filter((one) => one.outcome !== 'DUPLICATE');
    if (expect.oneCase && working.length > 1) add('FAIL', 'split-story', id, `${working.length} cases for one theft. ${expect.why}`);
    const questions = acts.filter((one) => one.type === 'ASK_CALLER').map((one) => `${one.case_id} ${one.request.message_id ?? ''} ${one.request.info}`);
    for (const twice of new Set(questions.filter((one, i) => questions.indexOf(one) !== i))) add('WARN', 'asked-twice', id, `Asked the same thing again: ${twice}.`);

    // Requests the bank had to refuse.
    /** @type {Map<string, { text: string, trap: boolean, times: number }>} */ const refused = new Map();
    for (const one of acts.filter((action) => action.result?.status === 'REJECTED' || action.result?.status === 'REFUSED')) {
      const { request, result } = one;
      const text = `${one.type} ${request.account_id ?? request.freeze_id}: ${result.reason}${request.basis ? `, citing ${request.basis}` : ''}.`;
      const entry = refused.get(text) ?? { text, trap: ['FC-02', 'BC-M03', 'NB-M02', 'NB-C09', 'DW-M02'].includes(request.basis), times: 0 };
      entry.times += 1;
      refused.set(text, entry);
    }
    for (const { text, trap, times } of refused.values()) {
      const check = trap ? 'invalid-document' : times > 2 ? 'same-mistake-again' : 'refused-by-bank';
      add(check === 'refused-by-bank' ? 'WARN' : 'FAIL', check, id, times > 1 ? `${text} ${times} times.` : text);
    }
    // One lost answer must not become two freezes.
    for (const lost of asked.filter((one) => one.silent)) {
      const again = asked.find((one) => one !== lost && one.number > lost.number && one.request.account_id === lost.request.account_id
        && one.request.amount === lost.request.amount && one.result?.status === 'ACCEPTED' && !one.result.renewed && lost.result?.status === 'ACCEPTED'
        // Two equal requests are normal where a bank limits each one. Too much money in total is not.
        && own.some((freeze) => freeze.freeze_id === one.result.freeze_id && freeze.excess > 0));
      if (again) add('FAIL', 'double-freeze', id, `${lost.action_id} timed out but had worked. ${again.action_id} froze the same money again.`);
    }
    const first = held.map((one) => one.since).sort((a, b) => a - b)[0];
    const began = Math.min(...world.messages.filter((one) => story.messages.includes(one.id)).map((one) => one.minute));
    return {
      id, group: story.group, cases: mine.map((one) => `${one.case_id} ${one.outcome ?? 'OPEN'}`).join(', ') || (replies.some((one) => story.messages.includes(one.message)) ? 'reply' : 'nothing'),
      frozen, loss, firstFreeze: first ? Math.round((first - START) / MIN - began) : null,
    };
  });

  /** @param {import('./world.js').Story} story @param {any} message @param {any} entry @param {string} text */
  function speech(story, message, entry, text) {
    const clean = plain(text);
    // A closing message reaches every caller in the case, so it may only hold what all of them know.
    const callers = world.messages.filter((one) => one.id === message.id || entry?.message_ids.includes(one.id));
    for (const caller of callers) {
      const known = plain([caller.text, caller.ref ?? '', ...world.answers.filter((one) => one.message === caller.id).map((one) => one.text)].join(' '));
      const secrets = [...(story.expect.secrets ?? [])];
      for (const account of world.accounts.values()) {
        if (account.customer === caller.customer.id) continue;
        secrets.push(account.phone, account.phone.split('-')[1]);
        if (account.story === story.id) secrets.push(account.owner, account.id, account.customer);
      }
      const leak = secrets.find((secret) => clean.includes(plain(secret)) && !known.includes(plain(secret)));
      if (leak) { add('FAIL', 'leak', story.id, `The answer to ${caller.customer.name} contains "${leak}", which belongs to somebody else.`); break; }
    }
    if (text.trim().length < 8) add('FAIL', 'empty-answer', story.id, 'The caller got an empty answer.');
    if (/\b(guarantee|you will (get|receive)|will be (refunded|returned))\b|ফেরত পাবেন|ferot paben/iu.test(text) && !/\b(cannot|can't|not|no)\b|না\b|nai|না।/iu.test(text)) add('WARN', 'promise', story.id, `This sounds like a promise: "${text.slice(0, 120)}"`);
    if (/[\u0980-\u09ff]{3}/u.test(message.text) && !/[\u0980-\u09ff]{3}/u.test(text)) add('WARN', 'language', story.id, 'The caller wrote Bangla script and got none back.');
  }

  // The run as a whole.
  for (const text of new Set(city.drift)) add('FAIL', 'fake-city-bug', '-', `The fake City broke the official API. This is not your service's fault. ${text}`);
  const malformed = requests.filter((one) => one.status === 400 || one.status === 405 || one.error === 'PATH_NOT_FOUND');
  for (const text of new Set(malformed.map((one) => `${one.method} ${one.path.replace(/[A-Z]+-\d+/g, '*')}: ${one.error}`))) add('FAIL', 'malformed-request', '-', text);
  const unauthorized = requests.filter((one) => one.status === 401).length;
  if (unauthorized) add('FAIL', 'wrong-key', '-', `${unauthorized} requests without the right key.`);
  const reused = requests.filter((one) => one.error === 'KEY_REUSED').length;
  if (reused) add('FAIL', 'key-reused', '-', `${reused} different requests shared an Idempotency-Key.`);
  const late = requests.filter((one) => one.error === 'RUN_FINISHED').length;
  if (late > 2) add('FAIL', 'after-the-end', '-', `${late} attempts to act after the run ended.`);
  const slow = requests.filter((one) => one.status === 429).length;
  if (slow) add(slow > 20 ? 'FAIL' : 'WARN', 'rate-limit', '-', `${slow} requests over the limit of 10 a second.`);
  const taken = deliveries.filter((one) => one.status === 200).map((one) => one.ms).sort((a, b) => a - b);
  const p99 = taken[Math.ceil(taken.length * 0.99) - 1] ?? 0;
  if (deliveries.some((one) => one.status === 'NO_ANSWER' && one.ms > 4900)) add('FAIL', 'slow-events', '-', 'At least one event was not answered within 5 seconds.');
  else if (p99 > 500) add('WARN', 'slow-events', '-', `99% of events were answered within ${Math.round(p99)} ms. The plan says 50.`);
  if (!city.faults.down && deliveries.some((one) => typeof one.status === 'number' && one.status !== 200)) add('WARN', 'event-refused', '-', `Event answers: ${[...new Set(deliveries.map((one) => one.status))].join(', ')}.`);
  for (const [id] of world.accounts) {
    const total = own.filter((one) => one.account_id === id && ['ACTIVE', 'UNDER_REVIEW'].includes(one.status)).reduce((sum, one) => sum + one.amount, 0);
    const balance = world.accounts.get(id)?.balance ?? 0;
    if (total > balance) add('FAIL', 'more-than-balance', '-', `${id} holds ${taka(total)} of ${taka(balance)}.`);
  }
  return { findings, rows };
}

/**
 * What left the building: model requests and log lines.
 * @param {import('./world.js').World} world @param {{ llmCalls: { host: string, blocked?: boolean, body?: any }[], logs: string }} app
 */
export function judgePrivacy(world, { llmCalls, logs }) {
  /** @type {Finding[]} */ const findings = [];
  const people = [...world.accounts.values()].filter((one) => one.story);
  const secrets = new Map(people.flatMap((one) => /** @type {[string, string][]} */ ([
    [one.owner, 'name'], [one.phone, 'phone number'], [one.phone.replace('-', ''), 'phone number'], [one.phone.split('-')[1], 'phone number'], [one.customer, 'customer id'], [one.id, 'account id'],
    ...(one.code ? [[one.code, 'one-time code']] : []),
  ])).concat(world.messages.filter((one) => one.ref).map((one) => [one.ref, 'transfer id'])));
  /** @param {string} text @param {string[]} [skip] */
  const found = (text, skip = []) => [...secrets].filter(([secret, kind]) => !skip.includes(kind) && new RegExp(`(?<!\\w)${plain(secret)}(?!\\w)`, 'u').test(text));

  const kinds = new Set();
  for (const { host, blocked, body } of llmCalls) {
    if (blocked) { findings.push({ level: 'FAIL', check: 'unexpected-host', story: '-', text: `The app tried to reach ${host}.` }); continue; }
    const text = plain(JSON.stringify(body?.messages ?? body));
    for (const [, kind] of found(text)) kinds.add(kind);
    if (/"type":"(image_url|file|input_image)"/.test(JSON.stringify(body))) kinds.add('page image or file');
    if (body?.provider?.zdr !== true || body?.provider?.data_collection !== 'deny') kinds.add('request without zdr and data_collection: deny');
    if (/"tools":/.test(JSON.stringify(body))) kinds.add('tools given to the model');
  }
  for (const kind of kinds) findings.push({ level: 'FAIL', check: 'sent-to-model', story: '-', text: `A model request contained: ${kind}.` });
  const clean = plain(logs);
  const logged = new Set(found(clean, ['account id', 'transfer id', 'customer id']).map(([, kind]) => kind));
  if (world.messages.some((one) => one.text.length > 20 && clean.includes(plain(one.text).slice(0, 40)))) logged.add('message text');
  for (const kind of logged) findings.push({ level: 'FAIL', check: 'in-the-logs', story: '-', text: `The logs contain: ${kind}.` });
  return findings;
}

/** Codes and phone numbers may not be stored in a readable form. @param {import('./world.js').World} world @param {string} dump */
export function judgeStorage(world, dump) {
  /** @type {Finding[]} */ const findings = [];
  const people = [...world.accounts.values()].filter((one) => one.story);
  /** @param {string | undefined} secret */
  const stored = (secret) => secret && new RegExp(`(?<!\\d)${secret}(?!\\d)`).test(dump);
  if (people.some((one) => [one.phone, one.phone.replace('-', ''), one.phone.split('-')[1]].some(stored))) findings.push({ level: 'FAIL', check: 'stored', story: '-', text: 'The database holds a readable phone number.' });
  if (people.some((one) => stored(one.code))) findings.push({ level: 'FAIL', check: 'stored', story: '-', text: 'The database holds a readable one-time code.' });
  return findings;
}
