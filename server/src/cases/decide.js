/**
 * The decision table (V3 §7E). Pure: the same facts always give the same answer with its reason.
 *
 * @typedef {'FREEZE' | 'HOLD' | 'WAIT' | 'NONE'} Verdict
 *   FREEZE: two signs, freeze and confirm. HOLD: one sign, temporary only. WAIT: not yet. NONE: no.
 * @typedef {{ verdict: Verdict, reason: string, groups: string[] }} Decision
 */

/** @param {...import('./signs.js').Findings} findings @returns {import('./signs.js').Findings} */
export const combine = (...findings) => ({
  signs: findings.flatMap((f) => f.signs),
  innocent: findings.flatMap((f) => f.innocent),
  unknown: findings.flatMap((f) => f.unknown),
});

/** For a credible claim, the first row that fits decides. @param {import('./signs.js').Findings} found @returns {Decision} */
export function decideFreeze(found) {
  // A group counts once, however many facts it holds.
  const groups = [...new Set(found.signs.map((s) => s.group))];
  const own = found.signs.filter((s) => s.about === 'ACCOUNT');
  // Every honest beginner has a new account, and facts about the victim do not change that.
  const onlyNew = own.length > 0 && own.every((s) => s.ageOnly);
  const strong = found.innocent.find((i) => i.strong);

  if (strong) return { verdict: 'NONE', groups, reason: `No freeze: ${lower(strong.fact)}` };
  if (!own.length) return { verdict: 'NONE', groups, reason: 'No freeze: nothing in the records points to this account itself' };
  if (groups.length >= 2 && !onlyNew) return { verdict: 'FREEZE', groups, reason: `${groups.length} different signs, including one about this account` };
  if (found.innocent.length === 0) {
    return { verdict: 'HOLD', groups, reason: onlyNew ? 'The account is new, and nothing else is wrong with it yet: a short hold at most'
      : 'One sign only: a short hold, kept only if a second sign appears' };
  }
  return { verdict: 'WAIT', groups, reason: `${onlyNew ? 'The account is only new' : 'One sign'}, but ${lower(found.innocent[0].fact)}: no freeze yet` };
}

/**
 * Is the claim credible? This never looks at the signs (V3 §7B).
 * @param {{ kind: string, debitVerified: boolean }} claim
 * @returns {'CREDIBLE' | 'UNCLEAR' | 'NOT_THEFT'}
 */
export function judgeClaim({ kind, debitVerified }) {
  if (['PURCHASE_DISPUTE', 'OWN_MISTAKE', 'WITHDRAWN', 'SPAM', 'QUESTION'].includes(kind)) return 'NOT_THEFT';
  return debitVerified && ['UNAUTHORIZED', 'DECEIVED'].includes(kind) ? 'CREDIBLE' : 'UNCLEAR';
}

/**
 * The most we may ask for at one account, from every limit at once.
 * @param {{
 *   safe: bigint, loss: bigint, cash: bigint, returned: bigint, claimed: bigint,
 *   balance: bigint | null, lockedHere: bigint
 * }} limits `claimed` is every hold and open request for this theft, `lockedHere` every hold and open
 *   request on this account
 */
export function allowedAmount({ safe, loss, cash, returned, claimed, balance, lockedHere }) {
  const limits = [safe, loss - cash - returned - claimed];
  // Until a run shows otherwise, assume that the balance still includes frozen money.
  if (balance !== null) limits.push(balance - lockedHere);
  const amount = limits.reduce((a, b) => (a < b ? a : b));
  return amount > 0n ? amount : 0n;
}

/**
 * How a theft case ends. Exactly one always fits (V3 §7, Closure).
 * @param {{ duplicate: boolean, rejected: boolean, loss: bigint, saved: bigint }} facts
 */
export function theftOutcome({ duplicate, rejected, loss, saved }) {
  if (duplicate) return 'DUPLICATE';
  if (rejected) return 'REJECTED';
  if (loss > 0n && saved >= loss) return 'RECOVERED';
  return saved > 0n ? 'PARTIAL' : 'LOST';
}

/**
 * A complaint about a freeze (V3 §7E, Release review).
 * @param {{
 *   ours: boolean, verdict: Verdict | null, holdShort: bigint, signs: number, tracedHere: boolean, explained: boolean
 * }} facts
 * @returns {{ release: boolean, unsure: boolean, reason: string }}
 */
export function decideRelease({ ours, verdict, holdShort, signs, tracedHere, explained }) {
  if (ours) {
    if (holdShort > 0n) return { release: true, unsure: false, reason: 'Less traced money reached the account than the freeze holds' };
    if (verdict === 'FREEZE' || verdict === 'HOLD') return { release: false, unsure: false, reason: 'The records still support this freeze' };
    return { release: true, unsure: false, reason: 'The records no longer support this freeze' };
  }
  if (signs > 0 || tracedHere) return { release: false, unsure: false, reason: 'The records speak against this account' };
  if (explained) return { release: true, unsure: false, reason: 'No sign against the account, and the records support the owner\'s explanation' };
  return { release: false, unsure: true, reason: 'We could not verify the explanation, so the earlier freeze stays' };
}

/** @param {string} text */
const lower = (text) => text[0].toLowerCase() + text.slice(1);

/**
 * May a freeze for good start before the caller's story is here? The story can still show that nobody
 * stole anything, and it takes a few minutes. So only when waiting could lose the money, and two
 * signs do not depend on the caller at all, or when somebody else reported the same account.
 * @param {import('./signs.js').Findings} found @param {boolean} moving traced money moved a moment ago
 */
export function mayFreezeBeforeStory(found, moving) {
  const groups = new Set(found.signs.filter((s) => (s.about === 'ACCOUNT' && !s.ageOnly) || s.group === 'ROUTE').map((s) => s.group));
  return groups.has('OTHER_REPORTS') || (moving && groups.size >= 2);
}
