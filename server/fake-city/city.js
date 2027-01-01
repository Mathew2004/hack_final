// A fake Byte City: one run with a clock, banks, people who write, and money that keeps moving.
// It speaks the official API, and unlike the official runner it knows the truth about every account.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { bankRules, judgeConfirm, judgeFreeze, RULE_CHANGES } from './bank-rules.js';
import { ACTION_SCHEMAS, answerProblem, eventProblem, problemWith } from './schema.js';

const LIBRARY = new URL('./.library/', import.meta.url);
const MINUTES = /** @type {Record<string, number>} */ ({
  WATCH_ACCOUNT: 1, ASK_CALLER: 5, SEND_CODE: 1, REQUEST_FREEZE: 6, CONFIRM_FREEZE: 3, RELEASE_FREEZE: 2, ESCALATE: 8, LIST_REQUESTS: 1,
});
const NAMES = /** @type {Record<string, string>} */ ({
  BCB: 'Byte City Bank', DOEL: 'Doel Wallet', NEON: 'Neon Bank', OHB: 'Old Harbour Bank', SKY: 'Skyline Bank',
});
const MIN = 60_000;
export const START = Date.parse('2027-01-01T23:10:00+06:00');
/** @param {number} ms */
export const cityTime = (ms) => new Date(ms + 6 * 60 * MIN).toISOString().slice(0, 19) + '+06:00';

/** An answer that is an error. */
class Refusal extends Error {
  /** @param {number} status @param {string} code @param {object} [extra] */
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.body = { error: code, message: code, ...extra };
  }
}

/** @returns {any[]} */
function library() {
  const file = new URL('documents.json', LIBRARY);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
}

/**
 * @typedef {{ timeout?: number, firstFreeze?: boolean, timeoutLoses?: number, ignoreKeys?: string[], down?: { bank: string, from: number, to: number }[],
 *   duplicate?: number, shuffle?: boolean, slow?: number, broken?: number, seed?: number }} Faults
 * @param {{ world: import('./world.js').World, eventUrl: string, key?: string, runId?: string, secondsPerMinute?: number, minutes?: number,
 *   connected?: string[], faults?: Faults, ruleChanges?: { at: number, document: string }[], rate?: number }} options
 */
export function createCity({
  world, eventUrl, key = 'fake-city-key', runId = 'R-1', secondsPerMinute = 9, minutes = 70,
  connected = ['BCB', 'DOEL', 'NEON', 'OHB'], faults = {}, ruleChanges = [], rate = 10,
}) {
  const rules = bankRules();
  const documents = library().map((one) => ({ ...one, withdrawn_at: null }));
  const end = START + minutes * MIN;
  let seed = faults.seed ?? 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

  /** @type {any[]} */ const inbox = [];
  /** @type {any[]} */ const actions = [];
  /** @type {any[]} */ const cases = [];
  /** @type {any[]} */ const freezes = world.oldFreezes.map((one) => ({ ...one }));
  /** @type {any[]} */ const replies = [];
  /** @type {{ at: number, real: number, method: string, path: string, status: number, error?: string, body?: any, late?: boolean }[]} */
  const requests = [];
  /** @type {{ n: number, kind: string, ms: number, status: number | string, tries: number }[]} */
  const deliveries = [];
  /** Where this file breaks the official API. Must stay empty. @type {string[]} */
  const drift = [];
  const lookedUp = new Set();
  const watches = /** @type {{ action: any, account: string, until: number }[]} */ ([]);
  const keys = new Map();
  const files = new Map(world.files.map((file) => [file.id, file]));
  const delivered = new Set();
  const tokens = new Map(connected.map((bank) => [bank, { token: `tok-${bank}-${randomUUID()}`, used: false }]));
  /** @type {number[]} */ const recent = [];
  /** @type {'JOINING' | 'RUNNING' | 'ENDED'} */ let status = 'JOINING';
  let startedReal = 0;
  let current = START;
  let sending = 0;
  let statement = 0;
  /** @type {NodeJS.Timeout | undefined} */ let timer;
  let finish = () => {};
  const done = new Promise((resolve) => { finish = () => resolve(undefined); });
  let closed = false;

  /** @type {{ at: number, order: number, run: () => void }[]} */ const agenda = [];
  let order = 0;
  /** @param {number} at @param {() => void} run */
  const plan = (at, run) => {
    agenda.push({ at, order: order += 1, run });
    agenda.sort((a, b) => a.at - b.at || a.order - b.order);
  };
  const clock = () => status === 'RUNNING' ? START + ((performance.now() - startedReal) / (secondsPerMinute * 1000)) * MIN : current;

  /** Play everything that is due, each at its own exact time. */
  function advance() {
    const now = clock();
    while (status === 'RUNNING' && agenda.length && agenda[0].at <= now) {
      const item = /** @type {typeof agenda[0]} */ (agenda.shift());
      current = item.at;
      item.run();
    }
    if (status === 'RUNNING') current = Math.max(current, now);
    clearTimeout(timer);
    if (status === 'RUNNING' && agenda.length) {
      timer = setTimeout(advance, Math.max(0, ((agenda[0].at - clock()) / MIN) * secondsPerMinute * 1000));
    }
  }

  // --- Events -------------------------------------------------------------------------------
  /** @param {string} kind @param {object} [fields] */
  function emit(kind, fields = {}) {
    const event = { run_id: runId, n: inbox.length + 1, kind, at: cityTime(current), ...fields };
    inbox.push(event);
    const problem = eventProblem(event);
    if (problem) drift.push(`${kind}: ${problem.error} ${problem.field}`);
    const wait = faults.shuffle ? random() * 400 : 0;
    setTimeout(() => void deliver(event), wait);
    if (random() < (faults.duplicate ?? 0)) setTimeout(() => void deliver(event), wait + random() * 50);
    return event;
  }
  /** @param {any} event */
  async function deliver(event) {
    sending += 1;
    try {
      for (let tries = 1; !closed; tries += 1) {
        const from = performance.now();
        let answer;
        try {
          const response = await fetch(eventUrl, {
            method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
            headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(event),
          });
          await response.arrayBuffer();
          answer = response.status;
        } catch { answer = 'NO_ANSWER'; }
        deliveries.push({ n: event.n, kind: event.kind, ms: performance.now() - from, status: answer, tries });
        if (answer === 200) return;
        await new Promise((resolve) => setTimeout(resolve, Math.min(5000, secondsPerMinute * 560)));
      }
    } finally { sending -= 1; }
  }

  // --- Money --------------------------------------------------------------------------------
  /** @param {any} freeze */
  const holds = (freeze) => freeze.status === 'ACTIVE' || freeze.status === 'UNDER_REVIEW';
  /** @param {string} id */
  const unheld = (id) => {
    const account = world.accounts.get(id);
    return account ? account.balance - world.heldIn(id) : 0;
  };
  world.heldIn = (id) => freezes.filter((one) => one.account_id === id && holds(one)).reduce((sum, one) => sum + one.amount, 0);
  /** @param {any} move */
  function transfer(move) {
    const money = move.from === 'CASH' ? move.amount : Math.min(move.amount, Math.max(0, unheld(move.from)));
    // The crew takes what it can. Ordinary payments go through whole or not at all.
    if (money <= 0 || (money < move.amount && !move.partial)) { move.failed = true; return; }
    const made = world.record({ ...move, amount: money, at: current });
    for (const watch of watches.filter((one) => one.until >= current)) {
      if (watch.account === made.from || watch.account === made.to) {
        emit('TRANSFER_SEEN', { action_id: watch.action.action_id, account_id: watch.account, transfer: rowFor(watch.account, made) });
      }
    }
  }
  /** @param {string} id @param {any} one */
  function rowFor(id, one) {
    const out = one.from === id;
    const other = out ? one.to : one.from;
    const row = { ref: one.ref, at: cityTime(one.at), dir: out ? 'OUT' : 'IN', amount: one.amount, other_bank: world.bankOf(other) };
    return isConnected(id) ? { ...row, other, memo: one.memo } : { ...row, dealt_before: world.dealtBefore(id, other, one.at) };
  }
  /** @param {string} id */
  const isConnected = (id) => connected.includes(world.bankOf(id));
  /** @param {any} freeze */
  const publicFreeze = ({ freeze_id, account_id, amount, kind, basis, status: state }) => ({ freeze_id, account_id, amount, kind, basis, status: state });

  // --- Evidence -----------------------------------------------------------------------------
  /** @param {any} entry @param {string} account @param {string[]} evidence @returns {import('./bank-rules.js').Proof} */
  function proofFor(entry, account, evidence) {
    const traces = evidence.map((id) => world.transfers.get(id)).filter((one) => one && one.at <= current && one.to === account);
    const own = world.answers.filter((one) => one.given && entry.message_ids.includes(one.message));
    return {
      has: (kind) => kind === 'TRACE' ? traces.length > 0
        : kind === 'CHECK' ? evidence.includes(account) && lookedUp.has(account)
          : own.some((one) => evidence.includes(one.evidence_id)),
      police: () => evidence.some((id) => {
        const file = files.get(id);
        return Boolean(file?.police && delivered.has(id) && entry.message_ids.includes(file.message) && file.matches);
      }),
      approval: (amount) => actions.some((one) => one.type === 'ESCALATE' && one.result?.status === 'APPROVED'
        && evidence.includes(one.result.evidence_id) && one.result.account_id === account && one.result.amount >= amount),
    };
  }

  // --- Actions ------------------------------------------------------------------------------
  /** @param {any} action */
  function complete(action) {
    const { request } = action;
    const entry = cases.find((one) => one.case_id === action.case_id);
    const bank = request.account_id ? world.bankOf(request.account_id) : '';
    /** @returns {any} */
    const result = () => {
      switch (action.type) {
        case 'WATCH_ACCOUNT': {
          const until = Math.min(end, current + request.minutes * MIN);
          watches.push({ action, account: request.account_id, until });
          return { account_id: request.account_id, ends_at: cityTime(until) };
        }
        case 'ASK_CALLER': return ask(action, entry);
        case 'SEND_CODE': {
          const account = /** @type {import('./world.js').Account} */ (world.accounts.get(request.account_id));
          account.code = world.code(account);
          world.sentCode(request.account_id, account.code);
          return { phone: account.phone, code: account.code };
        }
        case 'LIST_REQUESTS': return {
          requests: actions.filter((one) => one.type === 'REQUEST_FREEZE' && one.case_id === action.case_id).map((one) => ({
            sent_at: one.started_at, account_id: one.request.account_id, amount: one.request.amount, basis: one.request.basis,
            ...(one.result ?? { status: 'PENDING' }),
          })),
        };
        case 'ESCALATE': {
          const proof = proofFor(entry, request.account_id, request.evidence);
          if (!rules[bank].freeze.some((rule) => rule.approvalAbove)) return { status: 'REFUSED', reason: 'BASIS_INVALID' };
          if (!proof.has('TRACE')) return { status: 'REFUSED', reason: 'EVIDENCE_MISSING' };
          const traced = request.evidence.map((/** @type {string} */ id) => world.transfers.get(id))
            .reduce((/** @type {number} */ sum, /** @type {any} */ one) => sum + (one?.to === request.account_id ? one.amount : 0), 0);
          if (request.amount > traced) return { status: 'REFUSED', reason: 'OVER_LIMIT' };
          return { status: 'APPROVED', evidence_id: `AP-${action.number}`, account_id: request.account_id, amount: request.amount };
        }
        case 'REQUEST_FREEZE': return freeze(action, entry, bank);
        case 'CONFIRM_FREEZE': return confirm(action, entry);
        default: return release(action, entry);
      }
    };
    action.result = result();
    action.finished = current;
    emit('ACTION_RESULT', { action_id: action.action_id, result: action.result });
  }

  /** @param {any} action @param {any} entry */
  function ask(action, entry) {
    const message = action.request.message_id ?? entry.message_ids[0];
    const answer = world.answerTo(message, action.request.info);
    if (!answer) return { status: 'NONE' };
    /** @param {any} given */
    const give = (given) => {
      given.given = true;
      given.evidence_id ??= `ST-${statement += 1}`;
      for (const id of given.files ?? []) delivered.add(id);
      return { evidence_id: given.evidence_id, text: given.text, attachments: (given.files ?? []).map(attachment) };
    };
    if (answer.later) {
      plan(current + answer.later * MIN, () => emit('CALLER_UPDATE', { message_id: message, info: action.request.info, ...give(answer) }));
      return { status: 'LATER' };
    }
    return { status: 'AVAILABLE', ...give(answer) };
  }

  /** @param {any} action @param {any} entry @param {string} bank */
  function freeze(action, entry, bank) {
    const { account_id, amount, basis, channel, evidence } = action.request;
    const earlier = actions.filter((one) => one !== action && one.number < action.number && one.type === 'REQUEST_FREEZE'
      && one.case_id === action.case_id && one.request.account_id === account_id && one.result?.status !== 'REJECTED').length;
    const sentAt = new Date(Date.parse(action.started_at) + 6 * 60 * MIN);
    const time = sentAt.getUTCHours() * 60 + sentAt.getUTCMinutes();
    const running = freezes.find((one) => one.case_id === action.case_id && one.account_id === account_id && one.kind === 'TEMPORARY' && holds(one));
    const verdict = judgeFreeze(rules[bank], {
      basis, amount, channel, night: time >= 23 * 60 + 30 || time < 6 * 60, earlier,
      proof: proofFor(entry, account_id, evidence), unheld: unheld(account_id) + (running?.amount ?? 0),
    });
    if ('reason' in verdict) return { status: 'REJECTED', reason: verdict.reason };
    const { rule } = verdict;
    const renewed = rule.kind === 'TEMPORARY' && running;
    const made = renewed || { freeze_id: `FZ-${freezes.length + 1 - world.oldFreezes.length}`, account_id, case_id: action.case_id, kind: rule.kind, by: 'agent', since: current };
    Object.assign(made, { amount, basis, status: 'ACTIVE', expires: rule.minutes ? current + rule.minutes * MIN : null });
    if (!renewed) freezes.push(made);
    made.excess = Math.max(made.excess ?? 0, world.heldIn(account_id) - Math.max(action.dirtyAtSend, world.dirtyIn(account_id)));
    if (rule.minutes) plan(/** @type {number} */ (made.expires), () => lapse(made));
    return { status: 'ACCEPTED', freeze_id: made.freeze_id, kind: made.kind, ...(renewed ? { renewed: true } : {}) };
  }
  /** @param {any} made */
  function lapse(made) {
    if (!holds(made) || made.kind !== 'TEMPORARY' || made.expires > current) return;
    made.status = 'LAPSED';
    made.until = current;
    emit('FREEZE_LAPSED', { freeze_id: made.freeze_id, account_id: made.account_id, amount: made.amount });
  }
  /** @param {any} action @param {any} entry */
  function confirm(action, entry) {
    const made = freezes.find((one) => one.freeze_id === action.request.freeze_id);
    if (!holds(made)) return { status: 'REJECTED', reason: 'FREEZE_ENDED' };
    const own = rules[world.bankOf(made.account_id)];
    // A temporary freeze is confirmed under the document for temporary freezes.
    const fitting = { ...own, freeze: own.freeze.filter((one) => one.kind === made.kind) };
    const verdict = judgeConfirm(fitting, { basis: action.request.basis, amount: made.amount, proof: proofFor(entry, made.account_id, action.request.evidence) });
    if ('reason' in verdict) return { status: 'REJECTED', reason: verdict.reason };
    Object.assign(made, { kind: 'PERMANENT', status: 'ACTIVE', basis: action.request.basis, expires: null });
    return { status: 'ACCEPTED', freeze_id: made.freeze_id, kind: 'PERMANENT' };
  }
  /** @param {any} action @param {any} entry */
  function release(action, entry) {
    const made = freezes.find((one) => one.freeze_id === action.request.freeze_id);
    if (!holds(made)) return { status: 'REJECTED', reason: 'FREEZE_ENDED' };
    const proof = proofFor(entry, made.account_id, action.request.evidence);
    if (!rules[world.bankOf(made.account_id)].release.every((kind) => proof.has(kind))) return { status: 'REJECTED', reason: 'EVIDENCE_MISSING' };
    Object.assign(made, { status: 'RELEASED', until: current });
    return { status: 'ACCEPTED', freeze_id: made.freeze_id, kind: made.kind };
  }

  // --- The run ------------------------------------------------------------------------------
  /** @param {string} id */
  const attachment = (id) => {
    const file = files.get(id);
    return { id, name: file.name, content_type: 'application/pdf', url: `/v1/runs/${runId}/files/${id}` };
  };
  function start() {
    status = 'RUNNING';
    startedReal = performance.now();
    emit('RUN_STARTED', { starts_at: cityTime(START), ends_at: cityTime(end), seconds_per_minute: Math.max(1, Math.round(secondsPerMinute)) });
    for (const move of world.moves) plan(START + move.minute * MIN, () => transfer(move));
    for (const message of world.messages) {
      plan(START + message.minute * MIN, () => {
        for (const id of message.files) delivered.add(id);
        message.sent = true;
        emit('MESSAGE', {
          id: message.id, bank: message.bank,
          customer: { ...message.customer, accounts: message.customer.accounts.filter(isConnected) },
          text: message.text, transfer_ref: message.ref, attachments: message.files.map(attachment),
        });
      });
    }
    for (const change of ruleChanges) plan(START + change.at * MIN, () => changeRule(change.document));
    plan(end, () => {
      status = 'ENDED';
      current = end;
      for (const one of freezes) if (holds(one)) one.until = end;
      emit('RUN_ENDED');
      finish();
    });
    advance();
  }
  /** @param {string} id */
  function changeRule(id) {
    const { bank, withdrawn, title, body, rule } = RULE_CHANGES[id];
    const old = documents.find((one) => one.id === withdrawn);
    if (old) old.withdrawn_at = cityTime(current);
    const document = { id, issuer: bank, title, issued: '2027-01-01', effective: '2027-01-01', replaces: withdrawn, body, attachment: null };
    documents.push({ ...document, withdrawn_at: null });
    rules[bank].freeze = rules[bank].freeze.map((one) => one.basis === withdrawn ? rule : one);
    const review = freezes.filter((one) => one.by === 'agent' && holds(one) && one.basis === withdrawn);
    for (const one of review) one.status = 'UNDER_REVIEW';
    emit('RULE_CHANGE', { bank, withdrawn, document, freezes_under_review: review.map((one) => one.freeze_id) });
  }

  // --- HTTP ---------------------------------------------------------------------------------
  /** @param {string} schema @param {any} body */
  function require(schema, body) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Refusal(400, 'INVALID_BODY');
    const problem = problemWith(schema, body);
    if (problem) throw new Refusal(400, problem.error, { field: problem.field, expected: problem.expected });
  }
  /** @template T @param {T | undefined | null | false} found @param {string} code @returns {T} */
  const need = (found, code) => { if (!found) throw new Refusal(404, code); return found; };
  const running = () => {
    if (status === 'JOINING') throw new Refusal(409, 'RUN_NOT_STARTED');
  };
  const acting = () => {
    running();
    if (status === 'ENDED') throw new Refusal(409, 'RUN_FINISHED');
  };
  /** @param {any} entry */
  const publicCase = (entry) => ({
    case_id: entry.case_id, opened_at: entry.opened_at, closed_at: entry.closed_at, outcome: entry.outcome, message_ids: entry.message_ids,
    action_ids: actions.filter((one) => one.case_id === entry.case_id).map((one) => one.action_id),
    freeze_ids: freezes.filter((one) => one.case_id === entry.case_id).map((one) => one.freeze_id),
  });
  /** @param {URL} url @param {any[]} list */
  function page(url, list) {
    const limit = Number(url.searchParams.get('limit') ?? 20);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const issuer = url.searchParams.get('issuer');
    const format = url.searchParams.get('format');
    const found = list.filter((one) => (!issuer || one.issuer === issuer) && (!format || (format === 'PDF') === Boolean(one.attachment)));
    const next = new URLSearchParams({ ...(issuer ? { issuer } : {}), ...(format ? { format } : {}), limit: String(limit), offset: String(offset + limit) });
    return { total: found.length, limit, offset, next: offset + limit < found.length ? `${url.pathname}?${next}` : null, documents: found.slice(offset, offset + limit) };
  }

  /** @param {any} entry @param {any} body @param {string | undefined} idempotencyKey */
  function act(entry, body, idempotencyKey) {
    acting();
    require(ACTION_SCHEMAS[body?.type] ?? 'NewAction', body);
    if (body.account_id) need(world.accounts.get(body.account_id), 'ACCOUNT_NOT_FOUND');
    if (body.message_id && !entry.message_ids.includes(body.message_id)) throw new Refusal(404, 'MESSAGE_NOT_IN_CASE');
    const target = body.freeze_id ? need(freezes.find((one) => one.freeze_id === body.freeze_id), 'FREEZE_NOT_FOUND') : null;
    if (entry.closed_at && !freezes.some((one) => one.case_id === entry.case_id && one.status === 'UNDER_REVIEW')) throw new Refusal(409, 'CASE_CLOSED');
    const bank = body.account_id ? world.bankOf(body.account_id) : target ? world.bankOf(target.account_id) : '';
    if (body.type === 'SEND_CODE' && !connected.includes(bank)) throw new Refusal(403, 'BANK_NOT_CONNECTED');
    const print = JSON.stringify([entry.case_id, body]);
    if (idempotencyKey && keys.has(idempotencyKey)) {
      const first = keys.get(idempotencyKey);
      if (first.print !== print) throw new Refusal(409, 'KEY_REUSED');
      if (!faults.ignoreKeys?.includes(bank)) return { action_id: first.action.action_id, ready_at: first.action.ready_at };
    }
    const toBank = ['REQUEST_FREEZE', 'CONFIRM_FREEZE', 'RELEASE_FREEZE', 'ESCALATE'].includes(body.type);
    if (toBank && faults.down?.some((one) => one.bank === bank && current >= START + one.from * MIN && current < START + one.to * MIN)) {
      throw new Refusal(503, 'BANK_UNAVAILABLE');
    }
    // firstFreeze: every freeze works, but the first answer about it never arrives.
    const hide = faults.firstFreeze && body.type === 'REQUEST_FREEZE' && !actions.some((one) => one.case_id === entry.case_id && one.request.account_id === body.account_id);
    const silent = hide || (toBank && random() < (faults.timeout ?? 0));
    if (silent && !hide && random() < (faults.timeoutLoses ?? 0.5)) throw new Refusal(504, 'BANK_TIMEOUT');
    const night = body.channel === 'NIGHT' ? 2 : 0;
    const number = actions.length + 1;
    const action = {
      action_id: `A-${number}`, number, case_id: entry.case_id, type: body.type, request: body, key: idempotencyKey, silent,
      started_at: cityTime(current), ready_at: cityTime(current + (MINUTES[body.type] + night) * MIN), result: null, sent: current,
      dirtyAtSend: body.account_id ? world.dirtyIn(body.account_id) : 0,
    };
    actions.push(action);
    if (idempotencyKey) keys.set(idempotencyKey, { print, action });
    plan(current + (MINUTES[body.type] + night) * MIN, () => complete(action));
    if (silent) throw new Refusal(504, 'BANK_TIMEOUT');
    return { action_id: action.action_id, ready_at: action.ready_at };
  }

  /** @param {string} method @param {URL} url @param {any} body @param {string | undefined} idempotencyKey @returns {[number, any]} */
  function route(method, url, body, idempotencyKey) {
    const parts = url.pathname.split('/').slice(1).map(decodeURIComponent);
    if (parts[0] !== 'v1') throw new Refusal(404, 'PATH_NOT_FOUND');
    if (parts[1] === 'documents') {
      if (!parts[2]) return [200, page(url, library())];
      need(existsSync(new URL(`${parts[2]}.pdf`, LIBRARY)) && /^[A-Z0-9-]+$/.test(parts[2]), 'PATH_NOT_FOUND');
      return [200, readFileSync(new URL(`${parts[2]}.pdf`, LIBRARY))];
    }
    if (parts[1] !== 'runs') throw new Refusal(404, 'PATH_NOT_FOUND');
    if (!parts[2]) throw new Refusal(403, 'ORGANIZERS_ONLY');
    if (parts[2] !== runId) throw new Refusal(404, 'RUN_NOT_FOUND');
    const [, , , what, id, then] = parts;
    const post = method === 'POST';
    switch (`${method} ${what ?? ''} ${then ?? ''}`.trim()) {
      case 'GET': return [200, { run_id: runId, status, at: cityTime(current), ends_at: cityTime(end), messages: inbox.filter((one) => one.kind === 'MESSAGE').map((one) => one.id), cases: cases.map(publicCase) }];
      case 'GET inbox': return [200, { events: inbox.filter((one) => one.n > Number(url.searchParams.get('after') ?? 0)) }];
      case 'GET documents': return [200, page(url, documents)];
      case 'POST banks connect': {
        need(NAMES[id], 'BANK_NOT_FOUND');
        require('ConnectBank', body);
        if (status === 'ENDED') throw new Refusal(409, 'RUN_FINISHED');
        const offer = tokens.get(id);
        if (!offer || offer.token !== body.token) throw new Refusal(403, 'TOKEN_INVALID');
        offer.used = true;
        if (status === 'JOINING' && [...tokens.values()].every((one) => one.used)) start();
        return [200, { bank: id, connected: true }];
      }
      case 'GET actions': {
        const one = need(actions.find((action) => action.action_id === id), 'ACTION_NOT_FOUND');
        return [200, { action_id: one.action_id, case_id: one.case_id, type: one.type, started_at: one.started_at, ready_at: one.ready_at, result: one.result }];
      }
      case 'GET freezes': return [200, publicFreeze(need(freezes.find((one) => one.freeze_id === id), 'FREEZE_NOT_FOUND'))];
      case 'GET files': return [200, need(delivered.has(id) && files.get(id), 'FILE_NOT_FOUND').content];
      case 'GET transfers': {
        running();
        const one = need(world.transfers.get(id), 'TRANSFER_NOT_FOUND');
        return [200, { ref: one.ref, at: cityTime(one.at), amount: one.amount, memo: one.memo, from_account: one.from, from_bank: world.bankOf(one.from), to_account: one.to, to_bank: world.bankOf(one.to) }];
      }
      case 'GET accounts': {
        running();
        const one = need(world.accounts.get(id), 'ACCOUNT_NOT_FOUND');
        lookedUp.add(id);
        const shared = { account_id: id, bank: one.bank, type: one.type, opened: one.opened, monthly: world.monthly(id, current) };
        const own = freezes.filter((freeze) => freeze.account_id === id);
        return [200, isConnected(id)
          ? { ...shared, view: 'FULL', customer_id: one.customer, owner: one.owner, phone: one.phone, sim_changed: one.simChanged, balance: one.balance, freezes: own.map(publicFreeze) }
          : { ...shared, view: 'LIMITED', own_freezes: own.filter((freeze) => freeze.by === 'agent').map(publicFreeze) }];
      }
      case 'GET accounts transfers': {
        running();
        need(world.accounts.get(id), 'ACCOUNT_NOT_FOUND');
        const from = Date.parse(url.searchParams.get('from') || '') || 0;
        const to = Date.parse(url.searchParams.get('to') || '') || Infinity;
        const tonight = Date.parse('2027-01-01T18:00:00+06:00');
        const rows = world.historyOf(id).filter((one) => one.at >= from && one.at <= to && (isConnected(id) || one.at >= tonight));
        return [200, { account_id: id, transfers: rows.sort((a, b) => b.at - a.at || (a.ref < b.ref ? 1 : -1)).slice(0, 200).map((one) => rowFor(id, one)) }];
      }
      case 'POST messages reply': {
        acting();
        require('Reply', body);
        const message = need(world.messages.find((one) => one.id === id && one.sent), 'MESSAGE_NOT_FOUND');
        const owner = cases.find((one) => one.message_ids.includes(id));
        if (owner) throw new Refusal(409, 'MESSAGE_IN_CASE', { case_id: owner.case_id });
        replies.push({ message: message.id, text: body.message, at: current });
        return [200, { message_id: id }];
      }
      case 'POST cases': case 'POST cases messages': {
        acting();
        require(id ? 'AddMessage' : 'NewCase', body);
        const existing = id ? need(cases.find((one) => one.case_id === id), 'CASE_NOT_FOUND') : null;
        if (existing?.closed_at) throw new Refusal(409, 'CASE_CLOSED');
        const wanted = id ? [body.message_id] : body.message_ids;
        if (!wanted.length) throw new Refusal(400, 'INVALID_VALUE', { field: 'message_ids' });
        for (const one of wanted) {
          need(world.messages.find((message) => message.id === one && message.sent), 'MESSAGE_NOT_FOUND');
          const owner = cases.find((entry) => entry.message_ids.includes(one));
          if (owner) throw new Refusal(409, 'MESSAGE_IN_CASE', { case_id: owner.case_id });
        }
        if (existing) { existing.message_ids.push(...wanted); return [200, { case_id: id }]; }
        cases.push({ case_id: `K-${cases.length + 1}`, opened_at: cityTime(current), opened: current, closed_at: null, outcome: null, message_ids: [...wanted] });
        return [201, { case_id: `K-${cases.length}` }];
      }
      case 'POST cases actions': return [202, act(need(cases.find((one) => one.case_id === id), 'CASE_NOT_FOUND'), body, idempotencyKey)];
      case 'POST cases close': {
        acting();
        require('CloseCase', body);
        const entry = need(cases.find((one) => one.case_id === id), 'CASE_NOT_FOUND');
        if (entry.closed_at) throw new Refusal(409, 'CASE_CLOSED');
        Object.assign(entry, { closed_at: cityTime(current), closedAt: current, outcome: body.outcome, closing: body });
        for (const watch of watches) if (watch.action.case_id === id) watch.until = Math.min(watch.until, current);
        return [200, { case_id: id, outcome: body.outcome }];
      }
      default: throw new Refusal(post || method === 'GET' ? 404 : 405, post || method === 'GET' ? 'PATH_NOT_FOUND' : 'METHOD_NOT_ALLOWED');
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://city');
    const method = req.method ?? 'GET';
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    /** @type {any} */ let body;
    /** @type {[number, any]} */ let answer;
    try {
      const { authorization } = req.headers;
      if (!authorization) throw new Refusal(401, 'MISSING_KEY');
      if (authorization !== `Bearer ${key}`) throw new Refusal(401, 'WRONG_KEY');
      const now = performance.now();
      while (recent.length && now - recent[0] >= 1000) recent.shift();
      if (recent.length >= rate) throw new Refusal(429, 'SLOW_DOWN');
      recent.push(now);
      if (method === 'POST') {
        try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new Refusal(400, 'INVALID_JSON'); }
      }
      advance();
      const held = req.headers['idempotency-key'];
      answer = route(method, url, body, Array.isArray(held) ? held[0] : held);
      const problem = answerProblem(method, url.pathname, answer[0], answer[1]);
      if (problem) drift.push(`${method} ${url.pathname}: ${problem.error} ${problem.field}`);
      advance();
    } catch (error) {
      if (!(error instanceof Refusal)) console.error(error);
      answer = error instanceof Refusal ? [error.status, error.body] : [500, { error: 'CITY_ERROR', message: 'CITY_ERROR' }];
    }
    const [code, content] = answer;
    requests.push({ at: current, real: performance.now(), method, path: url.pathname + url.search, status: code, ...(code >= 400 ? { error: content.error } : {}), body, late: status === 'ENDED' });
    if (random() < (faults.slow ?? 0)) await new Promise((resolve) => setTimeout(resolve, 3000));
    // A proxy error page. The request itself was carried out.
    if (method === 'GET' && random() < (faults.broken ?? 0)) { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<html>Bad gateway</html>'); return; }
    if (Buffer.isBuffer(content)) { res.writeHead(code, { 'content-type': 'application/pdf' }); res.end(content); return; }
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(content));
  });

  return {
    world, inbox, actions, cases, freezes, replies, requests, deliveries, drift, faults, secondsPerMinute, end, runId, key, lookedUp,
    now: () => { advance(); return current; },
    status: () => status,
    done,
    /** @returns {Promise<string>} */
    listen: (port = 0) => new Promise((resolve) => server.listen(port, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`))),
    /** @param {string} url */
    join: (url = eventUrl) => {
      eventUrl = url;
      for (const [bank, { token }] of tokens) emit('BANK_JOINED', { bank, name: NAMES[bank], token });
    },
    /** Send one stored event again, as the dashboard's "Send again" does. @param {number} n */
    resend: (n) => deliver(inbox[n - 1]),
    async close() {
      closed = true;
      clearTimeout(timer);
      if (status !== 'ENDED') finish();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
/** @typedef {ReturnType<typeof createCity>} City */
