import { z } from 'zod';

/** Everyone else who issues a "directive" has no force (CN-01 §1). */
export const ISSUERS = Object.freeze(['BCB', 'DOEL', 'NEON', 'OHB', 'SKY', 'CITY']);

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** One clause of a bank document that we can check in code. Amounts are whole taka, inclusive. */
export const ruleSchema = z.strictObject({
  bank: z.enum(['BCB', 'DOEL', 'NEON', 'OHB', 'SKY']),
  action: z.enum(['FREEZE', 'CONFIRM', 'RELEASE']),
  /** The document to name as the basis. */
  document: z.string().min(1),
  effective: z.iso.date(),
  minAmount: z.int().min(1).default(1),
  maxAmount: z.int().min(1).nullable().default(null),
  proof: z.array(z.enum(['TRACE', 'ACCOUNT_CHECK', 'STATEMENT', 'POLICE_REPORT', 'APPROVAL'])).min(1),
  /** The length of a temporary freeze. Empty means that the freeze is permanent at once. */
  minutes: z.int().min(1).nullable().default(null),
  /** The rule applies between these times, which may pass midnight. */
  hours: z.strictObject({ from: clockTime, to: clockTime }).nullable().default(null),
  channel: z.literal('NIGHT').nullable().default(null),
  /** What a second request for one account in one case does. */
  repeat: z.enum(['REFUSED', 'ADDS', 'RENEWS']).default('REFUSED'),
  /** The words this rule comes from. */
  clause: z.string().min(1),
});
/** @typedef {import('zod').infer<typeof ruleSchema>} Rule */
/** @typedef {Rule['proof'][number]} Proof */
/** @typedef {{ withdrawn: string[], added: Rule[] }} RunChanges */

/** Minutes past midnight in the City (UTC+6). @param {number} at */
const minuteOfDay = (at) => Math.floor(at / 60000 + 360) % 1440;
/** @param {string} text */
const minutes = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));

/** @param {Rule} rule @param {number} at */
function inHours({ hours }, at) {
  if (!hours) return true;
  const [now, from, to] = [minuteOfDay(at), minutes(hours.from), minutes(hours.to)];
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

/**
 * The rules of one bank in force at this moment of this run.
 * @param {{ library: readonly Rule[], changes?: RunChanges, bank: string, action: Rule['action'], at: number }} query
 */
export function rulesInForce({ library, changes, bank, action, at }) {
  const today = new Date(at + 6 * 3600 * 1000).toISOString().slice(0, 10);
  return [...changes?.added ?? [], ...library].filter((rule) => rule.bank === bank && rule.action === action
    && !changes?.withdrawn.includes(rule.document) && rule.effective <= today && inHours(rule, at));
}

/**
 * @typedef {{ evidence: string[], missing: Proof[] }} ProofCheck
 * @typedef {Partial<Record<Proof, string[]>>} Available real evidence IDs, already checked for this account and case
 */

/** @param {Rule} rule @param {Available} available @returns {ProofCheck} */
export function checkProof(rule, available) {
  const missing = rule.proof.filter((proof) => !available[proof]?.length);
  return { missing, evidence: [...new Set(rule.proof.flatMap((proof) => available[proof] ?? []))] };
}

/**
 * Choose the document for a freeze (V3 §7E, "Every freeze must pass these checks").
 * A permanent rule comes first when two signs hold. A one-sign hold needs one we can undo.
 *
 * @param {{
 *   rules: Rule[], releaseRules: Rule[], amount: bigint, available: Available, short: boolean,
 *   coming?: Proof[]
 * }} query `short` is a one-sign hold, `coming` is proof that may still arrive
 * @returns {{ rule: Rule, amount: bigint, evidence: string[] } | { wait: Proof[], reason: string } | { refused: string }}
 */
export function chooseFreezeRule({ rules, releaseRules, amount, available, short, coming = [] }) {
  if (!rules.length) return { refused: 'No document of this bank allows a freeze now' };
  // We can end a hold ourselves if it lapses, or if the bank takes our own records as proof.
  const undoable = releaseRules.some((rule) => rule.proof.every((proof) => proof === 'TRACE' || proof === 'ACCOUNT_CHECK'));
  const usable = rules.filter((rule) => !short || rule.minutes !== null || undoable);
  if (!usable.length) return { refused: 'One sign is not enough here: this bank has no temporary freeze, and we could not undo it ourselves' };

  /** @param {Rule} rule */
  const cap = (rule) => (rule.maxAmount !== null && amount > BigInt(rule.maxAmount) ? BigInt(rule.maxAmount) : amount);
  const options = usable.filter((rule) => amount >= BigInt(rule.minAmount))
    .map((rule) => ({ rule, amount: cap(rule), ...checkProof(rule, available) }));
  /** @param {typeof options} list */
  const best = (list) => list.toSorted((a, b) =>
    Number(b.amount - a.amount) || Number(a.rule.minutes !== null) - Number(b.rule.minutes !== null)
    || b.rule.effective.localeCompare(a.rule.effective))[0];

  const ready = best(options.filter((option) => !option.missing.length));
  const waiting = best(options.filter((option) => option.missing.length && option.missing.every((proof) => coming.includes(proof))));
  // Wait only if the missing proof lets us hold more than we can hold now.
  if (ready && !(waiting && waiting.amount > ready.amount && ready.rule.repeat === 'REFUSED')) {
    return { rule: ready.rule, amount: ready.amount, evidence: ready.evidence };
  }
  if (waiting) return { wait: waiting.missing, reason: `${waiting.rule.document} asks for more proof` };
  const missing = [...new Set(options.flatMap((option) => option.missing))];
  return { refused: `The bank's rule needs proof we do not have: ${missing.join(', ')}` };
}

/**
 * The rule for a confirmation or a release. A new freeze rule also governs confirming older freezes.
 * "At most 40,000 in one request" limits new requests. A larger freeze that already stands is
 * confirmed under the clause for the largest amounts.
 * @param {{ rules: Rule[], amount: bigint, available: Available }} query
 */
export function chooseRule({ rules, amount, available }) {
  /** @param {bigint} value */
  const fitting = (value) => rules.filter((rule) => value >= BigInt(rule.minAmount) && (rule.maxAmount === null || value <= BigInt(rule.maxAmount)));
  const largest = rules.reduce((max, rule) => (BigInt(rule.maxAmount ?? 0) > max ? BigInt(rule.maxAmount ?? 0) : max), 0n);
  const found = fitting(amount);
  const options = (found.length ? found : fitting(amount < largest ? amount : largest))
    .toSorted((a, b) => b.effective.localeCompare(a.effective)).map((rule) => ({ rule, ...checkProof(rule, available) }));
  return options.find((option) => !option.missing.length) ?? options[0] ?? null;
}
