import { randomUUID } from 'node:crypto';
import { CityError } from '../../src/city/client.js';

/**
 * A small City for tests: accounts, payments, actions and a clock that the test moves. It answers in
 * the City's documented shapes and can lose answers, be down or ignore idempotency keys.
 */
export function createFakeCity({ startsAt = '2027-01-01T22:50:00+06:00', endsAt = '2027-01-01T23:55:00+06:00' } = {}) {
  let now = Date.parse(startsAt);
  const iso = (at = now) => new Date(at + 6 * 3600 * 1000).toISOString().replace(/\.\d+Z$/u, '+06:00');
  /** @type {any} */
  const state = {
    accounts: new Map(), transfers: new Map(), cases: new Map(), actions: new Map(), freezes: new Map(), replies: new Map(), events: [],
    /** What a caller answers, by info. @type {Record<string, any>} */ answers: {},
    /** Called before an action is stored. Return 'LOSE' to keep it and drop the answer, or 'DOWN'. */ fault: () => null,
    ignoreKeys: false, ends: new Map(), starts: 0,
  };
  const limited = new Set(['SKY']);
  const DURATION = /** @type {Record<string, number>} */ ({ WATCH_ACCOUNT: 1, ASK_CALLER: 5, REQUEST_FREEZE: 6, CONFIRM_FREEZE: 3, RELEASE_FREEZE: 2, ESCALATE: 8, LIST_REQUESTS: 1 });
  /** @param {string} id */
  const bankOf = (id) => ({ BC: 'BCB', DW: 'DOEL', NB: 'NEON', OH: 'OHB', SK: 'SKY' })[id.slice(0, 2)] ?? 'CASH';
  /** @param {string} code @param {number} [status] @param {string} [caseId] */
  const fail = (code, status = 404, caseId = undefined) => { throw new CityError(code, status, caseId); };
  /** @param {string} id */
  const frozen = (id) => [...state.freezes.values()].filter((f) => f.account_id === id && ['STARTING', 'ACTIVE', 'UNDER_REVIEW'].includes(f.status)).reduce((sum, f) => sum + f.amount, 0);

  /** @param {any} action */
  function finish(action) {
    const { request } = action;
    if (action.type === 'WATCH_ACCOUNT') return { account_id: request.account_id, ends_at: iso(now + request.minutes * 60000) };
    if (action.type === 'ASK_CALLER') {
      const answer = state.answers[request.info];
      if (!answer) return { status: 'NONE' };
      if (answer === 'LATER') return { status: 'LATER' };
      return { status: 'AVAILABLE', evidence_id: `ST-${action.action_id.slice(2)}`, text: answer.text ?? answer, attachments: answer.files ?? [] };
    }
    if (action.type === 'ESCALATE') return { status: 'APPROVED', evidence_id: `AP-${action.action_id.slice(2)}`, account_id: request.account_id, amount: request.amount };
    if (action.type === 'LIST_REQUESTS') {
      return { requests: [...state.actions.values()].filter((a) => a.case_id === action.case_id && a.type === 'REQUEST_FREEZE')
        .map((a) => ({ sent_at: a.started_at, account_id: a.request.account_id, amount: a.request.amount, basis: a.request.basis, status: 'PENDING' })) };
    }
    if (action.type === 'REQUEST_FREEZE') {
      const id = request.account_id;
      const same = [...state.freezes.values()].find((f) => f.account_id === id && f.case_id === action.case_id && f.status === 'ACTIVE');
      if (same && same.kind === 'TEMPORARY') {
        state.ends.set(same.freeze_id, now + 20 * 60000);
        return { status: 'ACCEPTED', freeze_id: same.freeze_id, kind: 'TEMPORARY', renewed: true };
      }
      if (same && bankOf(id) === 'BCB') return { status: 'REJECTED', reason: 'DUPLICATE_REQUEST' };
      if (state.accounts.get(id).balance - frozen(id) < request.amount) return { status: 'REJECTED', reason: 'INSUFFICIENT_BALANCE' };
      const freeze = {
        freeze_id: `FZ-${state.freezes.size + 1}`, account_id: id, amount: request.amount, basis: request.basis,
        // Doel accepts a freeze a moment before it starts, as in a real run.
        status: bankOf(id) === 'DOEL' ? 'STARTING' : 'ACTIVE',
        kind: request.basis === 'NB-C14' ? 'TEMPORARY' : 'PERMANENT', case_id: action.case_id,
      };
      state.freezes.set(freeze.freeze_id, freeze);
      // The circular says 30 minutes. The City ends it after 20.
      if (freeze.kind === 'TEMPORARY') state.ends.set(freeze.freeze_id, now + 20 * 60000);
      return { status: 'ACCEPTED', freeze_id: freeze.freeze_id, kind: freeze.kind };
    }
    const freeze = state.freezes.get(request.freeze_id) ?? fail('FREEZE_NOT_FOUND');
    if (!['ACTIVE', 'UNDER_REVIEW'].includes(freeze.status)) return { status: 'REJECTED', reason: 'FREEZE_ENDED' };
    if (action.type === 'CONFIRM_FREEZE') Object.assign(freeze, { kind: 'PERMANENT', status: 'ACTIVE', basis: request.basis });
    else freeze.status = 'RELEASED';
    return { status: 'ACCEPTED', freeze_id: freeze.freeze_id, kind: freeze.kind };
  }

  /** @param {any} f */
  const shownFreeze = ({ case_id: _case, ...f }) => f;
  const city = {
    connectBank: async (/** @type {string} */ _run, /** @type {string} */ bank) => ({ bank, connected: /** @type {const} */ (true) }),
    readInbox: async (/** @type {string} */ _run, /** @type {number} */ after) => state.events.filter((/** @type {any} */ e) => e.n > after),
    readRun: async () => ({ status: 'RUNNING', at: iso(), messages: [], cases: [...state.cases.values()] }),
    readAction: async (/** @type {string} */ _run, /** @type {string} */ id) => {
      const { request: _request, ...action } = state.actions.get(id) ?? fail('ACTION_NOT_FOUND');
      return action;
    },
    readFreeze: async (/** @type {string} */ _run, /** @type {string} */ id) => shownFreeze(state.freezes.get(id) ?? fail('FREEZE_NOT_FOUND')),
    readTransfer: async (/** @type {string} */ _run, /** @type {string} */ ref) => {
      const t = state.transfers.get(ref) ?? fail('TRANSFER_NOT_FOUND');
      return { ...t, from_bank: bankOf(t.from_account), to_bank: bankOf(t.to_account) };
    },
    readAccount: async (/** @type {string} */ _run, /** @type {string} */ id) => {
      const account = state.accounts.get(id) ?? fail('ACCOUNT_NOT_FOUND');
      const freezes = [...state.freezes.values()].filter((f) => f.account_id === id).map(shownFreeze);
      const { customer_id: _c, owner: _o, sim_changed: _s, balance: _b, ...basics } = account;
      return limited.has(bankOf(id)) ? { ...basics, view: 'LIMITED', own_freezes: freezes } : { ...account, view: 'FULL', freezes };
    },
    readAccountTransfers: async (/** @type {string} */ _run, /** @type {string} */ id) => [...state.transfers.values()]
      .filter((t) => t.from_account === id || t.to_account === id).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map((t) => {
        const inward = t.to_account === id;
        const other = inward ? t.from_account : t.to_account;
        const row = { ref: t.ref, at: t.at, dir: inward ? 'IN' : 'OUT', amount: t.amount, other_bank: bankOf(other) };
        return limited.has(bankOf(id)) ? { ...row, dealt_before: false } : { ...row, other };
      }),
    reply: async (/** @type {string} */ _run, /** @type {string} */ id, /** @type {string} */ text) => { state.replies.set(id, text); return {}; },
    openCase: async (/** @type {string} */ _run, /** @type {string[]} */ ids) => {
      const taken = [...state.cases.values()].find((c) => c.message_ids.includes(ids[0]));
      if (taken) fail('MESSAGE_IN_CASE', 409, taken.case_id);
      const id = `K-${state.cases.size + 1}`;
      state.cases.set(id, { case_id: id, closed_at: null, outcome: null, message_ids: [...ids], action_ids: [], freeze_ids: [] });
      return id;
    },
    addMessage: async (/** @type {string} */ _run, /** @type {string} */ id, /** @type {string} */ message) => { state.cases.get(id).message_ids.push(message); return {}; },
    startAction: async (/** @type {string} */ _run, /** @type {string} */ caseId, /** @type {any} */ body, /** @type {string} */ key) => {
      state.starts += 1;
      const fault = state.fault(body);
      if (fault === 'DOWN') fail('BANK_UNAVAILABLE', 503);
      if (fault === 'MISS') fail('BANK_TIMEOUT', 504);
      const before = state.ignoreKeys ? null : [...state.actions.values()].find((a) => a.key === key);
      if (before) {
        if (before.lost) state.cases.get(caseId).action_ids.push(before.action_id);
        before.lost = false;
        return { action_id: before.action_id, ready_at: before.ready_at };
      }
      if (state.cases.get(caseId).closed_at) fail('CASE_CLOSED', 409);
      const { type, ...request } = body;
      const id = `A-${state.actions.size + 1}`;
      state.actions.set(id, { action_id: id, case_id: caseId, type, request, key, started_at: iso(), ready_at: iso(now + DURATION[type] * 60000), result: null, lost: fault === 'LOSE' });
      // As in a real run: a lost request is in no list but LIST_REQUESTS, and its result never comes.
      if (fault !== 'LOSE') state.cases.get(caseId).action_ids.push(id);
      if (fault === 'LOSE') fail('BANK_TIMEOUT', 504);
      return { action_id: id, ready_at: iso(now + DURATION[type] * 60000) };
    },
    closeCase: async (/** @type {string} */ _run, /** @type {string} */ id, /** @type {any} */ closing) => {
      const item = state.cases.get(id);
      if (item.closed_at) fail('CASE_CLOSED', 409);
      Object.assign(item, { closed_at: iso(), outcome: closing.outcome, closing });
      return {};
    },
    readFile: async () => Buffer.from(''), readDocumentFile: async () => Buffer.from(''), readDocuments: async () => [],
  };

  /** @param {object} fields */
  const emit = (fields) => {
    const event = { run_id: 'R-1', n: state.events.length + 1, at: iso(), ...fields };
    state.events.push(event);
    return event;
  };
  return {
    city: /** @type {import('../../src/city/client.js').CityClient} */ (/** @type {unknown} */ (city)), state, emit,
    clock: () => now, iso,
    /** @param {string} id @param {object} [fields] */
    account(id, fields = {}) {
      state.accounts.set(id, {
        account_id: id, bank: bankOf(id), type: 'PERSONAL', opened: '2022-01-10', customer_id: `C-${id}`, owner: `Owner ${id.replace('-', '')}`, sim_changed: null, balance: 0,
        monthly: ['2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, in: 30000, out: 29000, count: 6 })), ...fields,
      });
    },
    /** A payment now, or some minutes ago. @param {string} from @param {string} to @param {number} amount @param {number} [ago] */
    pay(from, to, amount, ago = 0) {
      const ref = `TX-${1000001 + state.transfers.size}`;
      state.transfers.set(ref, { ref, at: iso(now - ago * 60000), amount, memo: '', from_account: from, to_account: to });
      if (state.accounts.has(from)) state.accounts.get(from).balance -= amount;
      if (state.accounts.has(to)) state.accounts.get(to).balance += amount;
      for (const a of state.actions.values()) {
        if (a.type === 'WATCH_ACCOUNT' && a.result && [from, to].includes(a.request.account_id)) emit({ kind: 'TRANSFER_SEEN', action_id: a.action_id, account_id: a.request.account_id, transfer: state.transfers.get(ref) });
      }
      return ref;
    },
    /** @param {string} text @param {{ customer: string, accounts: string[], bank?: string, ref?: string | null, files?: string[] }} who */
    say: (text, { customer, accounts, bank = 'BCB', ref = null, files = [] }) => emit({
      kind: 'MESSAGE', id: `MSG-${state.events.length + 1}`, bank, text, transfer_ref: ref, attachments: files.map((id) => ({ id, name: `${id}.pdf` })), customer: { id: customer, name: 'Test Person', accounts },
    }),
    /** Move the clock and deliver every result that is due. @param {number} minutes */
    pass(minutes) {
      for (let i = 0; i < minutes; i += 1) {
        now += 60000;
        for (const freeze of state.freezes.values()) if (freeze.status === 'STARTING') freeze.status = 'ACTIVE';
        for (const [id, end] of state.ends) {
          const freeze = state.freezes.get(id);
          if (now < end || freeze.kind !== 'TEMPORARY' || freeze.status !== 'ACTIVE') continue;
          freeze.status = 'LAPSED';
          emit({ kind: 'FREEZE_LAPSED', freeze_id: id, account_id: freeze.account_id, amount: freeze.amount });
        }
        for (const action of state.actions.values()) {
          if (action.result || Date.parse(action.ready_at) > now) continue;
          action.result = finish(action);
          if (action.lost) continue;
          if (action.result.freeze_id) state.cases.get(action.case_id).freeze_ids.push(action.result.freeze_id);
          emit({ kind: 'ACTION_RESULT', action_id: action.action_id, result: action.result });
        }
      }
    },
    ends: endsAt, starts: startsAt, token: randomUUID(),
  };
}
/** @typedef {ReturnType<typeof createFakeCity>} FakeCity */
