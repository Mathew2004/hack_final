import { ORDINARY } from '../rules/library.js';
import { POLICY } from './policy.js';

/**
 * Facts for and against an account, from bank records only (V3 §7D).
 * Receiving traced money is never a sign. Missing records are unknown and count for neither side.
 *
 * @typedef {'MOVEMENT' | 'ACCOUNT' | 'SENDERS' | 'BURST' | 'OTHER_REPORTS' | 'ROUTE' | 'DIRECT' | 'VICTIM_SIDE' | 'POLICE_REPORT'} Group
 * @typedef {{ group: Group, about: 'ACCOUNT' | 'THEFT', fact: string, ageOnly?: boolean }} Sign
 *   `ageOnly`: the account is new and does nothing else unusual, which is true of every honest beginner
 * @typedef {{ strong: boolean, fact: string, dealings?: boolean }} Innocent `dealings`: the victim paid this account before
 * @typedef {{ signs: Sign[], innocent: Innocent[], unknown: string[] }} Findings
 *
 * @typedef {import('./ledger.js').Transfer} Transfer
 * @typedef {import('./ledger.js').Move} Move
 * @typedef {{
 *   id: string, bank: string, full: boolean, type: string, opened: number,
 *   monthly: { month: string, in: number, out: number, count: number }[],
 *   customerId: string | null, simChanged: number | null, balance: bigint | null
 * }} Account
 */

const DAY = 24 * 3600 * 1000;
const MINUTE = 60 * 1000;
/** @param {bigint} sum @param {Move} move */
const addAmount = (sum, move) => sum + move.amount;

/** Did the account pass the traced money on within minutes? @param {Move[]} arrivals @param {Move[]} departures */
export function forwards(arrivals, departures) {
  const arrived = arrivals.reduce(addAmount, 0n);
  const soon = departures.filter((out) => arrivals.some((a) =>
    out.at >= a.at && out.at - a.at <= POLICY.forwardWithinMinutes * MINUTE)).reduce(addAmount, 0n);
  return arrived > 0n && soon * 100n >= arrived * POLICY.forwardSharePercent;
}

/**
 * Did money from strangers pass through earlier tonight? That shows what the account is for, even
 * while the traced money is still there.
 * @param {string} id @param {Transfer[]} tonight @param {Set<string | null>} known @param {string[]} traced
 */
function passedOnEarlier(id, tonight, known, traced) {
  const inward = tonight.filter((t) => t.to === id && t.from && t.from !== 'CASH' && !known.has(t.from) && !traced.includes(t.ref) && t.amount >= POLICY.strangerMinimum);
  const outward = tonight.filter((t) => t.from === id).sort((a, b) => a.at - b.at);
  const used = new Set();
  const passed = inward.toSorted((a, b) => a.at - b.at).filter((payment) => {
    const out = outward.find((t) => !used.has(t.ref) && t.at >= payment.at && t.at - payment.at <= POLICY.forwardWithinMinutes * MINUTE
      && t.amount * 100n >= payment.amount * POLICY.forwardSharePercent);
    if (out) used.add(out.ref);
    return Boolean(out);
  });
  return passed.length >= POLICY.passedOnBefore;
}

/** @param {Account} account @param {number} now */
const recentSim = ({ simChanged }, now) => simChanged !== null && simChanged <= now && now - simChanged <= POLICY.simChangeDays * DAY;

/** The City's calendar month at UTC+6, as 2027-01. @param {number} at */
const monthOf = (at) => new Date(at + 6 * 3600 * 1000).toISOString().slice(0, 7);
/** @param {string} from @param {string} to */
const monthsBetween = (from, to) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));

/**
 * Facts about the account that we might freeze.
 * @param {{
 *   account: Account | null, history: Transfer[], arrivals: Move[], departures: Move[], now: number,
 *   victimAccounts: string[], stolenRefs: string[], dealtBefore: boolean | null,
 *   otherVictims: number, explained?: boolean, burstWithMule?: boolean
 * }} input `arrivals` and `departures` are traced money at this account only
 * @returns {Findings}
 */
export function accountFindings(input) {
  const { account, history, arrivals, departures, now, victimAccounts, stolenRefs } = input;
  /** @type {Findings} */
  const found = { signs: [], innocent: [], unknown: [] };
  /** @param {Group} group @param {string} fact */
  const sign = (group, fact) => found.signs.push({ group, about: 'ACCOUNT', fact });
  const arrived = arrivals.reduce(addAmount, 0n);

  if (input.otherVictims > 0) {
    sign('OTHER_REPORTS', `Received money from ${input.otherVictims} other verified theft${input.otherVictims > 1 ? 's' : ''}`);
  }

  const forwarded = forwards(arrivals, departures);
  if (!forwarded && arrived > 0n && departures.length === 0) found.unknown.push('The money is still there, which proves nothing either way');
  if (!account) {
    if (forwarded) sign('MOVEMENT', 'Passed the traced money on within the hour');
    found.unknown.push('The account record could not be read');
    return found;
  }

  const before = now - POLICY.dealingsAgeHours * 3600 * 1000;
  const older = history.filter((t) => t.at < before);
  const known = new Set(older.flatMap((t) => [t.from, t.to]).filter((id) => id && id !== account.id && id !== 'CASH'));
  const business = ['BUSINESS', 'AGENT'].includes(account.type);

  const current = monthOf(now);
  const months = account.monthly.filter((m) => m.month < current).sort((a, b) => a.month.localeCompare(b.month));
  const ageDays = (now - account.opened) / DAY;
  const usual = months.length ? months.reduce((sum, m) => sum + BigInt(m.in), 0n) / BigInt(months.length) : null;
  const thisMonth = BigInt(account.monthly.find((m) => m.month === current)?.in ?? 0);
  const received = thisMonth > arrived ? thisMonth : arrived;
  const largest = arrivals.reduce((max, move) => (move.amount > max ? move.amount : max), 0n);
  const [monthGuide, largestGuide] = (ORDINARY[account.bank]?.[account.type] ?? [null, null]).map((value) => (value === null ? null : BigInt(value)));
  const beyondGuide = monthGuide !== null && largestGuide !== null && (received > monthGuide || largest > largestGuide);
  // The bank lists only months with activity. An old account without any has slept all that time.
  const asleep = months.length === 0 || monthsBetween(months[months.length - 1].month, current) >= POLICY.asleepMonths;
  const busier = usual !== null && received >= POLICY.suddenMinimum
    && received * 100n >= usual * (beyondGuide ? POLICY.suddenPercentBeyondGuide : POLICY.suddenPercent);
  const sudden = (asleep && received >= POLICY.suddenMinimum) || busier;
  if (ageDays < POLICY.newAccountDays) {
    const large = beyondGuide || (!business && received >= POLICY.largeForNew);
    found.signs.push({
      group: 'ACCOUNT', about: 'ACCOUNT', ageOnly: !large,
      fact: `Opened ${Math.floor(ageDays)} days ago${large ? ', and already received a large sum' : ''}`,
    });
  } else if (asleep && sudden) sign('ACCOUNT', 'No activity for months, and then a large payment tonight');
  else if (sudden) sign('ACCOUNT', 'Suddenly much busier than in earlier months');
  else if (usual === null && beyondGuide) sign('ACCOUNT', 'Received more than is ordinary for this kind of account');
  else if (usual === null) found.unknown.push('No earlier months to compare with');

  // An agent or a shop pays money out all day, so only its own history can speak against it.
  const tonight = history.filter((t) => t.at >= now - DAY / 2);
  if (forwarded) sign('MOVEMENT', 'Passed the traced money on within the hour');
  else if (!business && passedOnEarlier(account.id, tonight, known, arrivals.map((move) => move.ref))) {
    sign('MOVEMENT', 'Passed on other strangers\' money within the hour, several times tonight');
  }

  // Strangers are normal for an agent or a shop (DW-M02 §3), so this counts for other accounts only.
  const strangers = new Set(history.filter((t) => t.at >= before && t.to === account.id && t.amount >= POLICY.strangerMinimum
    && t.from && t.from !== 'CASH' && !known.has(t.from)).map((t) => t.from));
  if (!business && strangers.size >= POLICY.strangers) sign('SENDERS', `${strangers.size} people paid it for the first time tonight`);

  // A thief who empties an account in minutes picks the receivers. A shop could be one of them by
  // chance, but a private account that is paid together with a proven mule is not there by chance.
  if (input.burstWithMule && !business) sign('BURST', 'Paid in the same minutes as an account that passed stolen money on, from the same victim');

  // People lose phones every day, so a new SIM is written down and never counted (CN-02 §4).
  if (recentSim(account, now)) found.unknown.push('The SIM of this account was changed a few days ago, which alone means nothing');

  const steady = ageDays >= POLICY.steadyAgeDays && months.length >= POLICY.steadyMonths && !sudden
    && months.every((m) => m.count >= POLICY.steadyMonthlyCount);
  if (steady) {
    found.innocent.push({ strong: business, fact: business ? 'Long, steady business history that matches tonight' : 'Long, steady history' });
  }
  // Small change says nothing: this needs most of the money to go where it always went.
  const spent = departures.reduce(addAmount, 0n);
  if (spent > 0n && spent * 100n >= arrived * POLICY.forwardSharePercent && departures.every((out) => known.has(out.other))) {
    found.innocent.push({ strong: false, fact: 'Paid only people it also paid before tonight' });
  }

  /** @param {string[]} others */
  const dealtWith = (others) => older.some((t) => !stolenRefs.includes(t.ref)
    && ((t.from === account.id && others.includes(String(t.to))) || (t.to === account.id && others.includes(String(t.from)))));
  if (dealtWith(victimAccounts) || input.dealtBefore === true) {
    found.innocent.push({ strong: true, dealings: true, fact: 'Ordinary dealings with the victim before tonight' });
  } else if (!account.full && input.dealtBefore === null) {
    found.unknown.push('Earlier dealings with the victim are not visible');
  }
  if (dealtWith(arrivals.map((move) => String(move.other)).filter((id) => !victimAccounts.includes(id)))) {
    found.innocent.push({ strong: false, fact: 'Earlier dealings with the account that sent the money' });
  }
  if (input.explained) found.innocent.push({ strong: false, fact: 'Bank records support the owner\'s explanation' });
  if (!account.full) found.unknown.push('This bank is not connected, so the owner and balance are not visible');
  return found;
}

/**
 * Facts about the theft. They never show that a later recipient is involved.
 * @param {{
 *   victim: Account | null, victimHistory: Transfer[], stolen: { ref: string, at: number, amount: bigint, to: string | null },
 *   senderForwards: boolean, policeReport: boolean, burst?: boolean, now: number
 * }} input
 * @returns {Findings}
 */
export function theftFindings({ victim, victimHistory, stolen, senderForwards, policeReport, burst = false, now }) {
  /** @type {Findings} */
  const found = { signs: [], innocent: [], unknown: [] };
  /** @param {Group} group @param {string} fact */
  const sign = (group, fact) => found.signs.push({ group, about: 'THEFT', fact });

  if (senderForwards) sign('ROUTE', 'The account that sent the money here passed it on within minutes');
  if (policeReport) sign('POLICE_REPORT', 'A readable police report matches the debit');

  const earlier = victimHistory.filter((t) => t.ref !== stolen.ref && t.from === victim?.id
    && t.at < now - DAY);
  const largest = earlier.reduce((max, t) => (t.amount > max ? t.amount : max), 0n);
  if (victim && recentSim(victim, now)) found.unknown.push('The victim\'s SIM was changed a few days ago, which alone means nothing');
  if (earlier.length >= POLICY.unusualMinPayments && stolen.amount >= largest * POLICY.unusualMultiple) {
    sign('VICTIM_SIDE', 'Far above the victim\'s usual payments');
  } else if (burst) {
    sign('VICTIM_SIDE', 'The victim\'s account was emptied in several quick payments to different people');
  } else if (earlier.length < POLICY.unusualMinPayments) {
    found.unknown.push('Too few earlier payments to know what is usual for the victim');
  }
  return found;
}

/**
 * The stolen payment itself went to this account, the caller's own story fits, and the account
 * behaves oddly. Together that links the account to the theft. Being new is not odd behaviour, and
 * one fact in the owner's favour is enough to drop this.
 * @param {{ account: Findings, direct: boolean, storyFits: boolean }} input @returns {Sign[]}
 */
export function directLink({ account, direct, storyFits }) {
  const odd = account.signs.some((sign) => sign.about === 'ACCOUNT' && !sign.ageOnly);
  return direct && storyFits && odd && !account.innocent.length
    ? [{ group: 'DIRECT', about: 'THEFT', fact: 'The stolen payment went straight to this account, and the caller\'s story fits the records' }] : [];
}

/**
 * Do the records speak against the claim? (V3 §7B) Nothing may be wrong with any account that got the
 * money. Then either the caller paid that account before tonight, or it is a long-running business
 * and the amount in the claim is not the amount in the record.
 * @param {Findings[]} receivers the accounts that got the disputed payments @param {boolean} [wrongAmount]
 */
export const claimContradicted = (receivers, wrongAmount = false) => receivers.length > 0 && receivers.every((found) =>
  (found.innocent.some((fact) => fact.dealings) || (wrongAmount && found.innocent.some((fact) => fact.strong)))
  && !found.signs.some((sign) => sign.about === 'ACCOUNT' && !sign.ageOnly));
