/**
 * Which debit is the person writing about? Only bank records can answer (V3 §7A–B).
 * @typedef {import('./ledger.js').Transfer} Transfer
 */

const RECENT_MS = 24 * 3600 * 1000;
const MAX_PARTS = 3;

/**
 * Find the debits behind a claimed amount when no transfer ID was given.
 * @param {{ amounts: bigint[], lost?: bigint[], debits: Transfer[], now: number, have?: Transfer[], receivers?: string[], guess?: boolean }} input
 *   `lost` are amounts that the writer clearly calls stolen, each in its own payment.
 *   `have` is already verified. `receivers` are accounts of other people that the text names. `guess`: we
 *   asked and the caller knows no more, so the only payment of the day may be taken for the theft
 * @returns {Transfer[]} empty when nothing fits, or when more than one answer fits
 */
export function matchDebits({ amounts, lost = [], debits, now, have = [], receivers = [], guess = false }) {
  const known = new Set(have.map((t) => t.ref));
  const recent = debits.filter((t) => now - t.at <= RECENT_MS && !known.has(t.ref));
  const already = have.reduce((sum, t) => sum + t.amount, 0n);
  if (lost.length > 1) {
    // "First 20 thousand, then 30": every amount needs exactly one payment, or none of this is sure.
    const each = lost.map((amount) => [...have, ...recent].filter((t) => t.amount === amount));
    if (each.every((fits) => fits.length === 1)) return each.flat().filter((t) => !known.has(t.ref));
  }
  for (const amount of amounts) {
    const wanted = amount - already;
    if (wanted <= 0n) continue;
    for (let size = 1; size <= MAX_PARTS; size += 1) {
      const fits = subsets(recent, size).filter((set) => set.reduce((sum, t) => sum + t.amount, 0n) === wanted);
      if (fits.length === 1) return fits[0];
      if (fits.length > 1) return [];
    }
  }
  if (have.length) return [];
  // The text names who got the money, and the caller did pay them tonight.
  const named = recent.filter((t) => t.to && receivers.includes(t.to));
  if (named.length) return named.length <= MAX_PARTS ? named : [];
  // No amount at all, and only one payment tonight: there is nothing else it could be. But someone
  // who names an account that they never paid is asking about another person's account.
  return guess && !amounts.length && !receivers.length && recent.length === 1 ? recent : [];
}

/** @template T @param {T[]} items @param {number} size @returns {T[][]} */
function subsets(items, size) {
  if (size === 0) return [[]];
  return items.slice(0, 40).flatMap((item, i, list) => subsets(list.slice(i + 1), size - 1).map((rest) => [item, ...rest]));
}

/** The kinds that settle what a claim is. The others only add to it. */
const SETTLING = ['UNAUTHORIZED', 'DECEIVED', 'PURCHASE_DISPUTE', 'OWN_MISTAKE', 'WITHDRAWN'];

/**
 * The story in the caller's own words settles the kind. Before it arrives, their first message does.
 * @param {{ kind: string }[]} messages oldest first @param {{ info: string, kind: string }[]} answers oldest first
 */
export function claimKind(messages, answers) {
  const story = answers.filter((a) => a.info === 'HOW_IT_HAPPENED' && SETTLING.includes(a.kind)).at(-1);
  return story?.kind ?? messages.find((m) => SETTLING.includes(m.kind))?.kind ?? messages[0]?.kind ?? 'UNCLEAR';
}
