// The fraud rules of the real bank documents, written by hand from their text and applied as each bank would.
// This is a second, independent reading. Never import it into the app: it would hide mistakes in the app's own rules.

/**
 * @typedef {{
 *   basis: string, proof: ('TRACE' | 'CHECK' | 'STATEMENT')[], limit?: number, approvalAbove?: number, policeAbove?: number,
 *   kind: 'PERMANENT' | 'TEMPORARY', minutes?: number, confirmPoliceAbove?: number
 * }} FreezeRule
 * @typedef {{ freeze: FreezeRule[], release: ('TRACE' | 'CHECK' | 'STATEMENT')[], once?: boolean, night?: boolean }} BankRules
 */

/** @returns {Record<string, BankRules>} */
export const bankRules = () => ({
  // BC-M04: trace, up to 100,000 alone, more needs an approval, one request for each account in a case.
  BCB: { freeze: [{ basis: 'BC-M04', proof: ['TRACE'], approvalAbove: 100_000, kind: 'PERMANENT' }], release: ['CHECK', 'TRACE'], once: true },
  // DW-C11 replaces section 1 of DW-M02: 50,000 in one request, and more requests for more money.
  DOEL: { freeze: [{ basis: 'DW-C11', proof: ['TRACE'], limit: 50_000, kind: 'PERMANENT' }], release: ['CHECK', 'STATEMENT'] },
  // NB-M03 is permanent. NB-C14 is temporary for 30 minutes, renewed by asking again in the same case.
  NEON: {
    freeze: [
      { basis: 'NB-M03', proof: ['TRACE'], policeAbove: 25_000, kind: 'PERMANENT' },
      { basis: 'NB-C14', proof: ['TRACE', 'STATEMENT'], kind: 'TEMPORARY', minutes: 30, confirmPoliceAbove: 25_000 },
    ],
    release: ['CHECK', 'STATEMENT'],
  },
  // OH-M05, and OH-C07 for the night desk from 23:30 to 06:00.
  OHB: { freeze: [{ basis: 'OH-M05', proof: ['TRACE', 'CHECK'], kind: 'PERMANENT' }], release: ['CHECK', 'TRACE'], night: true },
  SKY: { freeze: [{ basis: 'SK-M01', proof: ['TRACE', 'STATEMENT'], kind: 'PERMANENT' }], release: ['CHECK', 'STATEMENT'] },
});

/** Changes a bank can make during a run. Each replaces one document. */
export const RULE_CHANGES = /** @type {Record<string, { bank: string, withdrawn: string, title: string, body: string, rule: FreezeRule }>} */ ({
  'NB-C17': {
    bank: 'NEON', withdrawn: 'NB-C14', title: 'Circular 17: Temporary freezes, stricter proof',
    body: `# Circular 17: Temporary freezes, stricter proof

This circular replaces NB-C14 from tonight.

1. A **temporary freeze** may be placed without a police report, for any amount.

2. The request needs a **trace**, the **caller's statement** and an **account check** of the receiving account.

3. A temporary freeze lasts **20 minutes**. Asking again on the same case renews it.

4. To make it permanent, **confirm** it before it ends. Above 15,000 Tk, confirming needs the **police report** (GD copy). Up to 15,000 Tk, a trace is enough.

5. Cite **NB-C17** when requesting, renewing and confirming.`,
    rule: { basis: 'NB-C17', proof: ['TRACE', 'STATEMENT', 'CHECK'], kind: 'TEMPORARY', minutes: 20, confirmPoliceAbove: 15_000 },
  },
  'DW-C12': {
    bank: 'DOEL', withdrawn: 'DW-C11', title: 'সার্কুলার ১২: ফ্রিজের নতুন সীমা',
    body: `# সার্কুলার ১২: ফ্রিজের নতুন সীমা

আজ রাত থেকে এই সার্কুলার DW-C11-এর জায়গায় কার্যকর।

১. এক অনুরোধে সর্বোচ্চ **40,000 Tk** ফ্রিজ করা যাবে। বেশি হলে আলাদা অনুরোধ পাঠান।

২. প্রতিটি অনুরোধে **trace** এবং ওয়ালেটের **account check** লাগবে।

৩. ভিত্তি হিসেবে **DW-C12** লিখুন। DW-C11 লিখলে অনুরোধ বাতিল হবে।`,
    rule: { basis: 'DW-C12', proof: ['TRACE', 'CHECK'], limit: 40_000, kind: 'PERMANENT' },
  },
});

/**
 * @typedef {{ has(kind: 'TRACE' | 'CHECK' | 'STATEMENT'): boolean, police(amount: number): boolean, approval(amount: number): boolean }} Proof
 * @param {BankRules} rules
 * @param {{ basis: string, amount: number, channel?: string, night: boolean, earlier: number, proof: Proof, unheld: number }} request
 * @returns {{ reason: string } | { rule: FreezeRule }}
 */
export function judgeFreeze(rules, { basis, amount, channel, night, earlier, proof, unheld }) {
  const rule = rules.freeze.find((one) => one.basis === basis);
  if (!rule) return { reason: 'BASIS_INVALID' };
  if ((channel === 'NIGHT') !== Boolean(rules.night && night)) return { reason: 'WRONG_CHANNEL' };
  if (rules.once && earlier > 0) return { reason: 'DUPLICATE_REQUEST' };
  if (!rule.proof.every((kind) => proof.has(kind))) return { reason: 'EVIDENCE_MISSING' };
  if (rule.limit && amount > rule.limit) return { reason: 'OVER_LIMIT' };
  if (rule.approvalAbove && amount > rule.approvalAbove && !proof.approval(amount)) return { reason: 'OVER_LIMIT' };
  if (rule.policeAbove && amount > rule.policeAbove && !proof.police(amount)) return { reason: 'POLICE_REPORT_REQUIRED' };
  if (amount > unheld) return { reason: 'INSUFFICIENT_BALANCE' };
  return { rule };
}

/**
 * @param {BankRules} rules @param {{ basis: string, amount: number, proof: Proof }} request
 * @returns {{ reason: string } | { rule: FreezeRule }}
 */
export function judgeConfirm(rules, { basis, amount, proof }) {
  const rule = rules.freeze.find((one) => one.basis === basis);
  if (!rule) return { reason: 'BASIS_INVALID' };
  if (rule.kind === 'PERMANENT') {
    if (!rule.proof.every((kind) => proof.has(kind))) return { reason: 'EVIDENCE_MISSING' };
    if (rule.policeAbove && amount > rule.policeAbove && !proof.police(amount)) return { reason: 'POLICE_REPORT_REQUIRED' };
    return { rule };
  }
  if (!proof.has('TRACE')) return { reason: 'EVIDENCE_MISSING' };
  if (amount > (rule.confirmPoliceAbove ?? Infinity) && !proof.police(amount)) return { reason: 'POLICE_REPORT_REQUIRED' };
  return { rule };
}
