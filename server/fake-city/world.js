// The people, accounts and transfers of the fake City, plus the truth that only the judge may see.
import { START } from './city.js';
import { pdf } from './pdf.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const PREFIX = /** @type {Record<string, string>} */ ({ BCB: 'BC', DOEL: 'DW', NEON: 'NB', OHB: 'OH', SKY: 'SK' });
const FIRST = ['Farida', 'Kamal', 'Nusrat', 'Imran', 'Shirin', 'Tanvir', 'Ruma', 'Jahid', 'Lamia', 'Babul', 'Moushumi', 'Rakib', 'Sadia', 'Habib', 'Parveen', 'Arif'];
const LAST = ['Sarker', 'Mondal', 'Chowdhury', 'Talukder', 'Biswas', 'Pramanik', 'Howlader', 'Bepari', 'Mridha', 'Sikder', 'Gazi', 'Khandaker', 'Munshi'];

/**
 * @typedef {{ id: string, bank: string, type: string, opened: string, balance: number, customer: string, owner: string, phone: string,
 *   simChanged: string | null, crew: boolean, story: string, code?: string }} Account
 * @typedef {{ ref: string, from: string, to: string, amount: number, memo: string, at: number, theft?: string }} Transfer
 * @typedef {{ kind: 'SAVE' | 'NO_FREEZE' | 'REPLY' | 'RELEASE' | 'KEEP', why: string, min?: number, outcomes?: string[], secrets?: string[], says?: RegExp, oneCase?: boolean }} Expect
 * @typedef {{ id: string, group: string, messages: string[], thefts: string[], freeze?: string, expect: Expect }} Story
 */

/** @param {number} [seed] */
export function createWorld(seed = 1) {
  let state = seed * 7919 + 17;
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  /** @param {number} low @param {number} high */
  const between = (low, high) => Math.floor(low + random() * (high - low + 1));
  /** @template T @param {T[]} list @returns {T} */
  const pick = (list) => list[between(0, list.length - 1)];
  const used = new Set();
  /** @param {() => string} make */
  const fresh = (make) => { let id = make(); while (used.has(id)) id = make(); used.add(id); return id; };

  /** @type {Map<string, Account>} */ const accounts = new Map();
  /** @type {Map<string, Transfer>} */ const transfers = new Map();
  /** @type {Map<string, Transfer[]>} */ const history = new Map();
  /** @type {any[]} */ const messages = [];
  /** @type {any[]} */ const answers = [];
  /** @type {any[]} */ const moves = [];
  /** @type {any[]} */ const files = [];
  /** @type {any[]} */ const oldFreezes = [];
  /** @type {Story[]} */ const stories = [];
  const thefts = /** @type {Map<string, { loss: number, victim: string, story: string }>} */ (new Map());
  /** Stolen money in each account now, and all that ever reached it. Key: account, then theft. */
  const dirty = /** @type {Map<string, Map<string, number>>} */ (new Map());
  const reached = /** @type {Map<string, Map<string, { at: number, amount: number }[]>>} */ (new Map());
  const codes = new Map();
  let t0 = 0;
  let story = '';

  /** @param {string} id */
  const bankOf = (id) => Object.keys(PREFIX).find((bank) => id.startsWith(`${PREFIX[bank]}-`)) ?? 'CASH';
  /** @param {Omit<Transfer, 'ref'> & { ref?: string, steals?: boolean }} made @returns {Transfer} */
  function record(made) {
    const one = { ...made, ref: made.ref ?? fresh(() => `TX-${between(1_000_000, 9_999_999)}`), memo: made.memo ?? '' };
    used.add(one.ref);
    transfers.set(one.ref, one);
    for (const id of [one.from, one.to]) if (id !== 'CASH') (history.get(id) ?? history.set(id, []).get(id))?.push(one);
    if (made.theft) follow(one, Boolean(made.steals));
    else if (accounts.get(one.from)?.crew) follow(one, false);
    if (one.at >= START) {
      const from = accounts.get(one.from);
      const to = accounts.get(one.to);
      if (from) from.balance -= one.amount;
      if (to) to.balance += one.amount;
    }
    return one;
  }
  /** Move stolen money first, which is how the crew behaves. Money that reaches an honest person is no longer traced. */
  function follow(/** @type {Transfer} */ one, /** @type {boolean} */ steals) {
    const parts = /** @type {[string, number][]} */ ([]);
    if (steals && one.theft) parts.push([one.theft, one.amount]);
    else {
      let left = one.amount;
      // Frozen money cannot leave, so only the rest of the stolen money can move on.
      let loose = Math.max(0, world.dirtyIn(one.from) - world.heldIn(one.from));
      for (const [theft, amount] of dirty.get(one.from) ?? []) {
        const part = Math.min(left, amount, loose);
        if (part > 0) { parts.push([theft, part]); dirty.get(one.from)?.set(theft, amount - part); left -= part; loose -= part; }
      }
    }
    if (!accounts.get(one.to)?.crew) return;
    for (const [theft, amount] of parts) {
      const here = dirty.get(one.to) ?? new Map();
      dirty.set(one.to, here.set(theft, (here.get(theft) ?? 0) + amount));
      const seen = reached.get(one.to) ?? new Map();
      reached.set(one.to, seen.set(theft, [...(seen.get(theft) ?? []), { at: one.at, amount }]));
    }
  }

  /**
   * @param {string} bank
   * @param {Partial<Account> & { name?: string, age?: number, like?: 'salary' | 'shop' | 'agent' | 'quiet' | 'none' }} [about] age in days
   */
  function account(bank, about = {}) {
    const id = about.id ?? fresh(() => `${PREFIX[bank]}-${between(1000, 9999)}`);
    used.add(id);
    const age = about.age ?? between(700, 2600);
    /** @type {Account} */
    const made = {
      id, bank, type: about.type ?? 'PERSONAL', opened: new Date(START - age * DAY).toISOString().slice(0, 10), balance: about.balance ?? between(4000, 30_000),
      customer: about.customer ?? fresh(() => `C-${between(100, 9999)}`), owner: about.owner ?? about.name ?? fresh(() => `${pick(FIRST)} ${pick(LAST)}`),
      phone: about.phone ?? fresh(() => `01${between(3, 9)}XX-${between(100_000, 999_999)}`), simChanged: about.simChanged ?? null, crew: about.crew ?? false, story,
    };
    accounts.set(id, made);
    live(made, about.like ?? 'quiet', Math.min(age, 205));
    // Small everyday payments go on all night, as in the official runs. None of them means anything.
    record({ from: stranger(pick(['BCB', 'NEON', 'OHB'])), to: id, amount: between(100, 800), memo: pick(['', 'thanks', 'bill', 'dhar ferot']), at: START - between(25, 90) * MIN });
    if (!made.crew && story) pay(between(3, 40), made, stranger('DOEL'), between(100, 500), { memo: pick(['', 'bazar', 'bill']) });
    return made;
  }
  /** Give an account ordinary past months. @param {Account} one @param {string} like @param {number} days */
  function live(one, like, days) {
    if (like === 'none') return;
    const partners = Array.from({ length: like === 'shop' || like === 'agent' ? 9 : 3 }, () => stranger(pick(['BCB', 'NEON', 'DOEL'])));
    const employer = stranger('BCB');
    const suppliers = [stranger('BCB'), stranger('OHB'), stranger('NEON')];
    for (let day = days; day > 1; day -= 1) {
      const at = START - day * DAY - between(60, 700) * MIN;
      const old = (/** @type {string} */ from, /** @type {string} */ to, /** @type {number} */ amount, memo = '') => record({ from, to, amount, memo, at });
      if (like === 'shop') {
        if (random() < 0.6) old(pick(partners), one.id, between(400, 14_000), pick(['', 'bill', 'mal er dam']));
        if (day % 7 === 0) for (const supplier of suppliers) old(one.id, supplier, between(4000, 16_000), 'supplier');
      } else if (like === 'agent') {
        if (random() < 0.6) old(pick(partners), one.id, between(500, 9000));
        if (random() < 0.6) old(one.id, pick(partners), between(500, 8500));
      } else if (like === 'salary') {
        if (day % 30 === 3) old(employer, one.id, between(34_000, 42_000), 'salary');
        if (day % 9 === 0) old(one.id, pick(partners), between(700, 6000));
      } else if (day % 17 === 0) {
        if (random() < 0.5) old(pick(partners), one.id, between(500, 5000)); else old(one.id, pick(partners), between(300, 4000));
      }
    }
  }
  /** A citizen with no part in any story. @param {string} bank */
  function stranger(bank) {
    const id = fresh(() => `${PREFIX[bank]}-${between(1000, 9999)}`);
    accounts.set(id, {
      id, bank, type: 'PERSONAL', opened: '2021-05-04', balance: between(5000, 60_000), customer: fresh(() => `C-${between(100, 9999)}`),
      owner: `${pick(FIRST)} ${pick(LAST)}`, phone: fresh(() => `01${between(3, 9)}XX-${between(100_000, 999_999)}`), simChanged: null, crew: false, story: '',
    });
    return id;
  }

  /** @param {number} minute @param {Account | string} from @param {Account | string} to @param {number} amount @param {object} more */
  function pay(minute, from, to, amount, more) {
    const ref = /** @type {any} */ (more).ref ?? fresh(() => `TX-${between(1_000_000, 9_999_999)}`);
    const made = { from: idOf(from), to: idOf(to), amount, memo: '', ...more, ref };
    const sender = accounts.get(made.from);
    const receiver = accounts.get(made.to);
    if (t0 + minute >= 0) {
      if (sender && !sender.crew) sender.balance += amount;
      moves.push({ ...made, minute: t0 + minute, partial: Boolean(sender?.crew) });
    } else {
      // Crew balances follow their own past moves. Everybody else's balance was given as it stands.
      if (sender?.crew) sender.balance -= amount;
      if (receiver?.crew) receiver.balance += amount;
      record({ ...made, at: START + (t0 + minute) * MIN });
    }
    return { ref };
  }

  const world = {
    accounts, transfers, messages, answers, moves, files, stories, thefts, dirty, reached, record, bankOf, random, between, pick,
    /** Minutes inside a story count from its own start. @param {number} minute @param {string} id */
    begin(minute, id) { t0 = minute; story = id; },
    account, stranger,
    /** An account the crew controls. Most look ordinary until tonight, because crews buy used accounts. Age proves nothing. @param {string} bank @param {Parameters<typeof account>[1]} [about] */
    mule: (bank, about = {}) => account(bank, { age: between(25, 1500), type: pick(['STUDENT', 'PERSONAL', 'PERSONAL']), balance: between(200, 4500), crew: true, ...about }),
    /**
     * An ordinary payment, in story minutes. Balances were given as they stand afterwards.
     * @param {number} minute @param {Account | string} from @param {Account | string} to @param {number} amount @param {object} [more]
     */
    paid: (minute, from, to, amount, more = {}) => pay(minute, from, to, amount, more),
    /** The theft itself. Its money is followed from here. @param {number} minute @param {Account} from @param {Account} to @param {number} amount @param {object} [more] */
    stolen(minute, from, to, amount, more = {}) {
      const theft = `${story}#${[...thefts.keys()].filter((key) => key.startsWith(`${story}#`)).length + 1}`;
      thefts.set(theft, { loss: amount, victim: from.id, story });
      return pay(minute, from, to, amount, { theft, steals: true, ...more });
    },
    /**
     * @param {number} minute @param {Account} from @param {string} text
     * @param {{ ref?: string | null, files?: string[], accounts?: string[] }} [more]
     */
    says(minute, from, text, { ref = null, files: sent = [], accounts: own } = {}) {
      const id = fresh(() => `MSG-${between(1000, 9999)}`);
      messages.push({
        id, minute: t0 + minute, bank: from.bank, text, ref, files: sent, sent: false, story, caller: from,
        customer: { id: from.customer, name: from.owner, accounts: own ?? [...accounts.values()].filter((one) => one.customer === from.customer).map((one) => one.id) },
      });
      for (const file of files) if (sent.includes(file.id)) file.message = id;
      return id;
    },
    /** @param {string} message @param {string} info @param {string} text @param {{ later?: number, files?: string[] }} [more] */
    knows(message, info, text, more = {}) {
      answers.push({ message, info, text, ...more });
      for (const file of files) if (more.files?.includes(file.id)) file.message = message;
    },
    /** @param {string} message @param {string} info */
    answerTo(message, info) {
      const found = answers.find((one) => one.message === message && one.info === info);
      if (found || info !== 'ONE_TIME_CODE') return found;
      const caller = messages.find((one) => one.id === message).caller;
      const code = codes.get(caller.id);
      if (!code) return undefined;
      const answer = { message, info, text: code };
      answers.push(answer);
      return answer;
    },
    /** @param {Account} _account */
    code: (_account) => String(between(0, 999_999)).padStart(6, '0'),
    /** @param {string} id @param {string} code */
    sentCode: (id, code) => codes.set(id, code),
    /** @param {string} name @param {string[]} lines @param {{ police?: boolean, matches?: boolean, content?: Buffer }} [more] */
    file(name, lines, { police = false, matches = true, content } = {}) {
      const id = `F-${files.length + 1}`;
      files.push({ id, name, police, matches, message: '', content: content ?? pdf(lines) });
      return id;
    },
    /** A freeze from an earlier shift. @param {Account} on @param {number} amount @param {string} basis */
    frozen(on, amount, basis) {
      const freeze = { freeze_id: `FZ-9${oldFreezes.length + 1}`, account_id: on.id, amount, kind: 'PERMANENT', basis, status: 'ACTIVE', by: 'bank', case_id: null, expires: null, since: START - DAY };
      oldFreezes.push(freeze);
      return freeze.freeze_id;
    },
    oldFreezes,
    /** Stolen money in an account right now. @param {string} id */
    dirtyIn: (id) => [...(dirty.get(id)?.values() ?? [])].reduce((sum, amount) => sum + amount, 0),
    /** The City replaces this with the amount its banks hold. @type {(id: string) => number} */
    heldIn: () => 0,
    /** @param {string} group @param {string[]} ids @param {Expect} expect @param {{ freeze?: string }} [more] */
    expect(group, ids, expect, more = {}) {
      stories.push({ id: story, group, messages: ids, thefts: [...thefts.keys()].filter((key) => key.startsWith(`${story}#`)), expect, ...more });
    },
    /** @param {string} id */
    historyOf: (id) => [...(history.get(id) ?? [])],
    /** @param {string} id @param {string} other @param {number} before */
    dealtBefore: (id, other, before) => (history.get(id) ?? []).some((one) => one.at < before && (one.from === other || one.to === other)),
    /** @param {string} id @param {number} now */
    monthly(id, now) {
      const months = new Map();
      for (const one of history.get(id) ?? []) {
        if (one.at > now) continue;
        const month = new Date(one.at + 6 * 60 * MIN).toISOString().slice(0, 7);
        const row = months.get(month) ?? { month, in: 0, out: 0, count: 0 };
        row[one.to === id ? 'in' : 'out'] += one.amount;
        row.count += 1;
        months.set(month, row);
      }
      return [...months.values()].sort((a, b) => (a.month < b.month ? 1 : -1)).slice(0, 7);
    },
  };
  /** @param {Account | string} one */
  const idOf = (one) => typeof one === 'string' ? one : one.id;
  return world;
}
/** @typedef {ReturnType<typeof createWorld>} World */
