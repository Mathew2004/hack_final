import { words } from './words.js';

/** @typedef {import('../ai/read.js').Reading} Reading */

/** Kinds that only make sense together with what the client wrote before. */
const VAGUE = ['FOLLOW_UP', 'UNCLEAR'];
const STORIES = ['UNAUTHORIZED', 'DECEIVED', 'UNFREEZE_REQUEST', 'PURCHASE_DISPUTE', 'OWN_MISTAKE'];
const TEXTS = /** @type {const} */ ({
  UNFREEZE_REQUEST: 'REPORT_FREEZE', PURCHASE_DISPUTE: 'DISPUTE', OWN_MISTAKE: 'REPORT_MISTAKE', WITHDRAWN: 'REPORT_WITHDRAWN',
  THANKS: 'THANKS', SPAM: 'SPAM',
});

/**
 * What to tell a client in our own portal. Pure: nothing is looked up, because a portal login does
 * not prove who owns an account (AGENTS.md, rule 8).
 * @param {Reading[]} readings of this report, oldest first. The last one is being answered
 * @param {boolean} asksAccount the last message asks about a balance
 * @returns {{ text: string | null, reason: string }} no text means a general question, for the bank's papers
 */
export function answerReport(readings, asksAccount) {
  const last = readings[readings.length - 1];
  const story = VAGUE.includes(last.kind) ? readings.findLast((item) => STORIES.includes(item.kind)) : undefined;
  const kind = story?.kind ?? last.kind;
  // A bare transaction ID has no language of its own.
  const language = (story ?? last).language;
  const known = story ? 'It adds to what the client wrote before. ' : '';

  if (kind === 'QUESTION') {
    return asksAccount || last.accounts.length
      ? { text: words('REPORT_ACCOUNT', language), reason: 'It asks about an account, and this login does not prove who owns it' }
      : { text: null, reason: 'A general question' };
  }
  if (kind === 'UNAUTHORIZED' || kind === 'DECEIVED') {
    const named = readings.some((item) => item.transfers.length);
    return {
      text: [words('REPORT_THEFT', language), ...(named ? [] : [words('REPORT_ASK_ID', language)])].join(' '),
      reason: `${known}The client reports a theft${named ? ' and names a payment' : ' without a transaction ID'}. Nothing was checked in the bank records`,
    };
  }
  const name = kind === 'UNCLEAR' || kind === 'FOLLOW_UP' ? 'REPORT_UNCLEAR' : TEXTS[kind];
  return { text: words(name, language), reason: `${known}Read as: ${kind.toLowerCase().replaceAll('_', ' ')}` };
}
