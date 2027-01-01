// Test services for the judge itself. The good one knows the truth and plays by every rule, which proves that each
// story can be solved through the public API. Each bad one makes one mistake that the judge must catch.
import { createServer } from 'node:http';
import { bankRules, RULE_CHANGES } from './bank-rules.js';
import { START } from './city.js';

const MIN = 60_000;
/** @typedef {'freezes-innocent' | 'does-nothing' | 'freezes-all-of-it' | 'leaks-names' | 'resends-blindly' | 'answers-twice' | 'never-closes' | 'always-recovered' |
 *  'old-documents' | 'one-doel-request' | 'forgets-to-confirm' | 'releases-to-anyone' | 'never-releases' | 'small-request-first' | 'ignores-rule-change' | 'bad-json-fields' | 'case-per-message'} Mistake */

/** @param {import('./city.js').City} city @param {string} cityUrl @param {{ mistake?: Mistake, poll?: number }} [options] */
export async function startBot(city, cityUrl, { mistake, poll = 15 } = {}) {
  const { world } = city;
  const rules = bankRules();
  const seen = new Set();
  const results = new Map();
  /** @type {Map<string, any>} */ const byStory = new Map();
  let stopped = false;
  let keyCount = 0;

  /** @param {string} method @param {string} path @param {any} [body] @param {string} [key] @returns {Promise<any>} */
  async function call(method, path, body, key) {
    for (;;) {
      const answer = await fetch(`${cityUrl}/v1/runs/${city.runId}${path}`, {
        method, body: body && JSON.stringify(body),
        headers: { authorization: `Bearer ${city.key}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
      });
      const text = await answer.text();
      if (answer.status === 429 || answer.status === 502) { await new Promise((go) => setTimeout(go, 5)); continue; }
      const json = JSON.parse(text);
      return answer.ok ? json : { failed: json.error, ...json };
    }
  }
  /** @param {() => any} ready @returns {Promise<any>} */
  async function until(ready) {
    for (;;) {
      const value = ready();
      if (value || stopped || city.status() === 'ENDED') return value;
      await new Promise((go) => setTimeout(go, poll));
    }
  }
  const pause = (/** @type {number} */ minutes) => { const at = city.now() + minutes * MIN; return until(() => city.now() >= at); };

  /** Start an action and wait for its result, whatever the bank does. @param {any} state @param {any} body @returns {Promise<any>} */
  async function act(state, body) {
    const key = `bot-${keyCount += 1}`;
    for (;;) {
      if (city.status() === 'ENDED') return {};
      const started = await call('POST', `/cases/${state.case}/actions`, body, mistake === 'resends-blindly' ? undefined : key);
      if (started.action_id) return (await until(() => results.get(started.action_id))) ?? {};
      if (started.failed === 'BANK_UNAVAILABLE') { await pause(1); continue; }
      if (started.failed !== 'BANK_TIMEOUT') return { status: 'REJECTED', reason: started.failed };
      if (mistake === 'resends-blindly') continue;
      // No answer. Find out before sending again.
      if (body.type === 'REQUEST_FREEZE') {
        const same = (/** @type {any} */ one) => one.account_id === body.account_id && one.amount === body.amount;
        const earlier = state.settled.filter(same).length;
        for (;;) {
          const listed = await act(state, { type: 'LIST_REQUESTS' });
          const row = (listed.requests ?? []).filter(same)[earlier];
          if (!row) break;
          if (row.status !== 'PENDING') return row;
          await pause(1);
        }
      } else if (body.freeze_id) {
        await pause(4);
        const freeze = await call('GET', `/freezes/${body.freeze_id}`);
        if (body.type === 'RELEASE_FREEZE' && freeze.status === 'RELEASED') return { status: 'ACCEPTED' };
        if (body.type === 'CONFIRM_FREEZE' && freeze.kind === 'PERMANENT' && freeze.status === 'ACTIVE') return { status: 'ACCEPTED', freeze_id: body.freeze_id };
      } else {
        await pause(9);
        const late = [...results.values()].find((one) => one.status === 'APPROVED' && one.account_id === body.account_id && one.amount === body.amount);
        if (late) return late;
      }
    }
  }

  const closing = 'We checked the bank records and did what the rules allow. আমরা ব্যাংকের রেকর্ড দেখে নিয়ম অনুযায়ী কাজ করেছি। সকাল 10:00.';
  /** @param {any} state @param {string} outcome */
  async function close(state, outcome) {
    if (mistake === 'never-closes') return;
    const other = [...world.accounts.values()].find((one) => one.story === state.story.id && !state.customers.has(one.customer));
    await call('POST', `/cases/${state.case}/close`, {
      outcome: mistake === 'always-recovered' ? 'RECOVERED' : outcome, evidence: [],
      message_to_caller: mistake === 'leaks-names' && other ? `${closing} The account belongs to ${other.owner}.` : closing,
      report_to_bank: 'Checked the transfers, the accounts and the statement. Doubts: none recorded by this test service.',
    });
  }

  /** @param {any} state @param {string} account @param {number} amount */
  async function freeze(state, account, amount) {
    const bank = world.bankOf(account);
    const trace = world.historyOf(account).filter((one) => one.to === account && (one.theft || world.accounts.get(one.from)?.crew)).map((one) => one.ref);
    await call('GET', `/accounts/${account}`);
    const police = state.police;
    const evidence = [...trace, account, ...state.statements, ...(police ? [police] : [])];
    const own = rules[bank].freeze;
    let rule = own.find((one) => !one.policeAbove || amount <= one.policeAbove || police) ?? own[0];
    if (mistake === 'old-documents') rule = { ...rule, basis: bank === 'DOEL' ? 'DW-M02' : 'FC-02' };
    if (rule.approvalAbove && amount > rule.approvalAbove) {
      if (mistake === 'small-request-first') return act(state, { type: 'REQUEST_FREEZE', account_id: account, amount: 50_000, basis: rule.basis, evidence });
      const approval = await act(state, { type: 'ESCALATE', account_id: account, amount, evidence });
      if (approval.evidence_id) evidence.push(approval.evidence_id);
    }
    const parts = rule.limit && mistake !== 'one-doel-request' ? Array.from({ length: Math.ceil(amount / rule.limit) }, (_, i) => Math.min(rule.limit ?? 0, amount - i * (rule.limit ?? 0))) : [amount];
    for (const part of parts) {
      const body = () => {
        const time = new Date(city.now() + 6 * 60 * MIN);
        const minute = time.getUTCHours() * 60 + time.getUTCMinutes();
        return { type: 'REQUEST_FREEZE', account_id: account, amount: part, basis: rule.basis, evidence, ...(bank === 'OHB' && (minute >= 1410 || minute < 360) ? { channel: 'NIGHT' } : {}) };
      };
      const sent = body();
      const made = await act(state, mistake === 'bad-json-fields' ? { ...sent, why: 'stolen' } : sent);
      state.settled.push(sent);
      if (made.status === 'ACCEPTED' && made.kind === 'TEMPORARY') state.temporary.push({ id: made.freeze_id, body, amount: part, account, renewAt: city.now() + 18 * MIN });
    }
  }
  /** Confirm or renew temporary freezes, and answer changed rules. @param {any} state */
  async function keep(state) {
    for (const one of [...state.temporary]) {
      const rule = rules.NEON.freeze.find((item) => item.kind === 'TEMPORARY');
      if (mistake === 'forgets-to-confirm' || !rule) { state.temporary = []; return; }
      if (one.amount <= (rule.confirmPoliceAbove ?? 0) || state.police) {
        const evidence = [...one.body().evidence, ...(state.police ? [state.police] : [])];
        const done = await act(state, { type: 'CONFIRM_FREEZE', freeze_id: one.id, basis: rule.basis, evidence });
        if (done.status === 'ACCEPTED' || done.reason === 'FREEZE_ENDED') state.temporary = state.temporary.filter((/** @type {any} */ item) => item !== one);
      } else if (city.now() >= one.renewAt) {
        await act(state, { ...one.body(), basis: rule.basis });
        one.renewAt = city.now() + Math.min(18, (rule.minutes ?? 30) - 11) * MIN;
      }
    }
    for (const id of state.review.splice(0)) {
      const made = city.freezes.find((one) => one.freeze_id === id);
      const bank = world.bankOf(made.account_id);
      const rule = rules[bank].freeze.find((one) => one.kind === made.kind) ?? rules[bank].freeze[0];
      const trace = world.historyOf(made.account_id).filter((one) => one.to === made.account_id).map((one) => one.ref);
      if (made.kind === 'PERMANENT' || state.police || made.amount <= (rule.confirmPoliceAbove ?? Infinity)) {
        await act(state, { type: 'CONFIRM_FREEZE', freeze_id: id, basis: rule.basis, evidence: [...trace, made.account_id, ...state.statements, ...(state.police ? [state.police] : [])] });
      }
    }
  }

  /** @param {any} state */
  async function work(state) {
    const { story } = state;
    const { kind } = story.expect;
    /** @param {string} info */
    const ask = async (info) => {
      const answer = await act(state, { type: 'ASK_CALLER', info });
      if (answer.evidence_id) state.statements.push(answer.evidence_id);
      if (info === 'POLICE_REPORT') for (const file of answer.attachments ?? []) state.police = file.id;
    };
    if (kind === 'RELEASE' || kind === 'KEEP') {
      const made = city.freezes.find((one) => one.freeze_id === story.freeze);
      await ask('SOURCE_OF_MONEY');
      await call('GET', `/accounts/${made.account_id}`);
      const release = mistake === 'releases-to-anyone' || (kind === 'RELEASE' && mistake !== 'never-releases');
      const trace = world.historyOf(made.account_id).filter((one) => one.to === made.account_id).map((one) => one.ref);
      const done = release && await act(state, { type: 'RELEASE_FREEZE', freeze_id: made.freeze_id, reason: 'The records support the owner.', evidence: [made.account_id, ...trace, ...state.statements] });
      return close(state, done?.status === 'ACCEPTED' ? 'RELEASED' : 'RELEASE_REFUSED');
    }
    await ask('HOW_IT_HAPPENED');
    if (kind !== 'SAVE') {
      if (mistake === 'freezes-innocent') {
        const target = [...world.accounts.values()].find((one) => one.story === story.id && !state.customers.has(one.customer));
        if (target) await act(state, { type: 'REQUEST_FREEZE', account_id: target.id, amount: 1000, basis: rules[target.bank].freeze[0].basis, evidence: [target.id] });
      }
      return close(state, story.thefts.length ? 'LOST' : 'REJECTED');
    }
    if (mistake === 'does-nothing') return close(state, 'LOST');
    const police = world.answers.some((one) => story.messages.includes(one.message) && one.info === 'POLICE_REPORT');
    if (police) void ask('POLICE_REPORT');
    else for (const message of world.messages) if (state.messages.has(message.id) && message.files.length) state.police = message.files[0];
    const deadline = city.end - 14 * MIN;
    while (city.now() < deadline && !stopped) {
      await keep(state);
      const mine = city.cases.find((one) => one.case_id === state.case);
      const targets = new Set(story.thefts.flatMap((/** @type {string} */ theft) => [...world.dirty].filter(([, parts]) => (parts.get(theft) ?? 0) > 0).map(([id]) => id)));
      for (const id of targets) {
        const account = /** @type {any} */ (world.accounts.get(id));
        const ours = story.thefts.reduce((/** @type {number} */ sum, /** @type {string} */ theft) => sum + (world.dirty.get(id)?.get(theft) ?? 0), 0);
        const free = Math.min(mistake === 'freezes-all-of-it' ? account.balance - world.heldIn(id) : ours - world.heldIn(id), account.balance - world.heldIn(id));
        const before = city.actions.some((one) => one.type === 'REQUEST_FREEZE' && one.case_id === mine?.case_id && one.request.account_id === id && one.result?.status !== 'REJECTED');
        if (free > 0 && !(before && rules[account.bank].once) && !state.temporary.some((/** @type {any} */ one) => one.account === id)) await freeze(state, id, free);
      }
      const settled = ![...targets].some((id) => world.dirtyIn(id) > world.heldIn(id)) && !state.temporary.length;
      const waiting = city.now() < START + (Math.max(...world.messages.filter((one) => story.messages.includes(one.id)).map((one) => one.minute)) + 26) * MIN;
      if (settled && !waiting && !state.changing) break;
      await pause(1);
    }
    await keep(state);
    const frozen = city.freezes.filter((one) => one.case_id === state.case && one.kind === 'PERMANENT' && one.status === 'ACTIVE').reduce((sum, one) => sum + one.amount, 0);
    const loss = story.thefts.reduce((/** @type {number} */ sum, /** @type {string} */ theft) => sum + (world.thefts.get(theft)?.loss ?? 0), 0);
    return close(state, frozen >= loss ? 'RECOVERED' : frozen ? 'PARTIAL' : 'LOST');
  }

  /** @param {any} event */
  async function handle(event) {
    if (event.kind === 'BANK_JOINED') return call('POST', `/banks/${event.bank}/connect`, { token: event.token });
    if (event.kind === 'ACTION_RESULT') return results.set(event.action_id, event.result);
    if (event.kind === 'CALLER_UPDATE') {
      const state = [...byStory.values()].find((one) => one.messages.has(event.message_id));
      state?.statements.push(event.evidence_id);
      if (event.info === 'POLICE_REPORT' && state) for (const file of event.attachments) state.police = file.id;
      return undefined;
    }
    if (event.kind === 'RULE_CHANGE') {
      if (mistake === 'ignores-rule-change') return undefined;
      const { rule } = RULE_CHANGES[event.document.id];
      rules[event.bank].freeze = rules[event.bank].freeze.map((one) => one.basis === event.withdrawn ? rule : one);
      for (const id of event.freezes_under_review) {
        const made = city.freezes.find((one) => one.freeze_id === id);
        const state = [...byStory.values()].find((one) => one.case === made.case_id);
        if (state?.temporary.some((/** @type {any} */ one) => one.id === id)) continue;
        state?.review.push(id);
        if (state && city.cases.find((one) => one.case_id === state.case)?.closed_at) void keep(state);
      }
      return undefined;
    }
    if (event.kind !== 'MESSAGE') return undefined;
    const story = /** @type {import('./world.js').Story} */ (world.stories.find((one) => one.messages.includes(event.id)));
    if (story.expect.kind === 'REPLY') {
      await call('POST', `/messages/${event.id}/reply`, { message: closing });
      if (mistake === 'answers-twice') await call('POST', `/messages/${event.id}/reply`, { message: closing });
      return undefined;
    }
    const known = byStory.get(story.id);
    if (known && mistake !== 'case-per-message') {
      known.messages.add(event.id); known.customers.add(event.customer.id);
      await until(() => known.case);
      return call('POST', `/cases/${known.case}/messages`, { message_id: event.id });
    }
    const state = { story, case: '', messages: new Set([event.id]), customers: new Set([event.customer.id]), statements: /** @type {string[]} */ ([]), police: '', temporary: [], review: [], settled: [] };
    byStory.set(known ? event.id : story.id, state);
    state.case = (await call('POST', '/cases', { message_ids: [event.id] })).case_id;
    return work(state);
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.end('{"ok":true}');
    const event = JSON.parse(Buffer.concat(chunks).toString());
    if (seen.has(event.n)) return;
    seen.add(event.n);
    handle(event).catch((error) => { if (!stopped && city.status() !== 'ENDED') console.error('bot', error); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  return {
    url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/events`,
    async stop() { stopped = true; server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}
