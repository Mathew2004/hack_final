/**
 * Every threshold the decisions use, in one place. These are starting values (V3 §7E).
 * Tune them on all problems together, never for one person, account or problem.
 */
export const POLICY = Object.freeze({
  /** Money that leaves this soon after it arrived counts as forwarding (BC-C08: within the hour). */
  forwardWithinMinutes: 60,
  /** The share of the traced money that must leave, in percent. */
  forwardSharePercent: 50n,
  newAccountDays: 90,
  /** A new private account that gets this much is more than a beginner. A new shop may well sell that much. */
  largeForNew: 20000n,
  /** Tonight against an ordinary month of the same account, in percent. */
  suddenPercent: 250n,
  /** Less is enough when the bank's own guide for this kind of account is passed as well. */
  suddenPercentBeyondGuide: 200n,
  /** Smaller sums are never called sudden. In taka. */
  suddenMinimum: 5000n,
  /** No activity for this many months, and then money tonight. */
  asleepMonths: 3,
  /** Payments from strangers tonight that were passed on, before the traced money came. */
  passedOnBefore: 2,
  /** First-time senders in one night (CN-03 §২). */
  strangers: 3,
  /** Everyone gets small sums from new people. In taka. */
  strangerMinimum: 1000n,
  /** Stolen money that moved this recently is still on the run, so waiting could lose it. */
  movingMinutes: 10,
  /** Stolen payments this close together are one burst. */
  burstMinutes: 15,
  steadyAgeDays: 365,
  steadyMonths: 4,
  steadyMonthlyCount: 5,
  simChangeDays: 7,
  unusualMultiple: 3n,
  unusualMinPayments: 5,
  /** Earlier dealings count only when they are older than this. The crew can send a test payment. */
  dealingsAgeHours: 24,
  /**
   * A mule also buys groceries. A small payment that clean money could have covered is not worth locking
   * a shop's account for. In taka.
   */
  smallestFreeze: 1000n,
  maxOrders: 120,
  maxTrailAccounts: 40,
});

/** City minutes for each action, and the time we keep spare (V3 §4). */
export const MINUTES = Object.freeze({
  ask: 5, freeze: 6, /** Skyline took 14 in a run. */ slowFreeze: 14, confirm: 3, release: 2, approve: 8, watch: 1,
  spare: 2,
  /** Neon promises 30 minutes and ended a freeze after 20 (in a run). Believe the City, for every document. */
  temporaryShare: 2 / 3,
  /** Review a one-sign hold this long before it expires: two tries to confirm and 2 spare. */
  reviewBefore: 8,
  /** With nothing left to do, wait this long for the money to move before closing. */
  quiet: 12,
  /** The same, unless every account that holds the money is clearly honest. */
  patience: 25,
  watchFor: 30,
  /** Where a bank has no temporary freeze, review our own one-sign hold after this long. */
  ownReview: 20,
});
