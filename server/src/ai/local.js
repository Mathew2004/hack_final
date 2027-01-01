/**
 * Read a message without a model: for an outage, an empty budget or structured answers (V3 §5).
 * It knows common phrases only, and says UNCLEAR when they do not settle it.
 */

/** @typedef {'UNAUTHORIZED' | 'DECEIVED' | 'PURCHASE_DISPUTE' | 'OWN_MISTAKE' | 'WITHDRAWN' | 'UNFREEZE_REQUEST' | 'QUESTION' | 'FOLLOW_UP' | 'THANKS' | 'SPAM' | 'UNCLEAR'} Kind */

/** The first match decides, so the narrow phrases come first. @type {[Kind, RegExp][]} */
const PHRASES = [
  ['WITHDRAWN', /(?:churi|চুরি|fraud|scam|theft|stolen)\s*(?:chilo |ছিল )?(?:na|না|noy|নয়)\b|not (?:a |really )?(?:theft|stolen|fraud|scam)|(?:cancel|withdraw).*(?:report|complaint)/iu],
  ['THANKS', /^(?!.*(?:churi|চুরি|stolen|gone|chole ge|চলে গে|freeze|ফ্রিজ)).*(?:dhonnobad|ধন্যবাদ|thank)/iu],
  ['SPAM', /lottery|লটারি|congratulation|click (?:here|koren)|১০০% গ্যারান্টি|100% guarantee|offer.*(?:link|inbox)/iu],
  ['UNFREEZE_REQUEST', /un-?freeze|(?:freeze|frozen|ফ্রিজ|atk[ae]|আটক|block|lock).*(?:keno|কেন|why|khul|খুল|char|chhar|ছাড়|release|tule|তুলে|remove|rakh|রাখ)|(?:why|keno|কেন).*(?:freeze|frozen|ফ্রিজ|আটক|atk[ae])|(?:tulte|তুলতে) (?:parchi|parsi|পারছি|পারতেছি) (?:na|না)/iu],
  // "not tricked" must never read as tricked.
  ['OWN_MISTAKE', /(?:wrong|vul|bhul|ভুল)\s*(?:number|account|amount|nambar|নম্বর|নাম্বার|digit)|typing mistake|instead of|vule pathai|ভুলে পাঠ/iu],
  ['DECEIVED', /(?<!not |n't |na )(?:tricked|cheated|scammed|deceived)|protaron|প্রতারণা|প্রতারক|thok(?:aise|iye)|ঠকি|fake (?:police|officer|bank)|(?:bank|police|officer|ব্যাংক|পুলিশ).*(?:seje|সেজে|bole call|phone kor|ফোন)|otp|pin (?:nise|niye)|double dibe|arrest/iu],
  ['UNAUTHORIZED', /(?:ami|আমি|i)\s*(?:kichu\s*)?(?:kori|pathai|পাঠাই|করি)?\s*(?:ni|nai|নি|নাই)|পাঠাইনি|করিনি|did ?n.t (?:send|make|do)|without my (?:permission|knowledge)|unauthori[sz]ed|\b(?:stolen|robbed)\b|(?:churi|চুরি)\s*(?:ho|hoi|hoy|kor|gec|গে|হ|ক)|(?:taka|টাকা|money).*(?:chole ge|gone|চলে গে|kete|কেটে|churi|চুরি|stolen|missing)|hack/iu],
  ['PURCHASE_DISPUTE', /deliver|ডেলিভারি|refund|ferot dey na|product|পণ্য|নষ্ট মাল|seller|dokandar.*kharap/iu],
  ['QUESTION', /\?|koyta|কয়টা|কখন|kokhon|what time|how (?:do|can|much)|kivabe|কিভাবে|কীভাবে|janat?e chai|জানতে চাই/iu],
];

/** @param {string} text @returns {Kind} */
export const readKind = (text) => PHRASES.find(([, pattern]) => pattern.test(text))?.[0] ?? 'UNCLEAR';

/** @param {string} text @returns {'bn' | 'banglish' | 'en'} */
export function readLanguage(text) {
  if (/[\u0980-\u09ff]/u.test(text)) return 'bn';
  // English messages say "taka" too, so that word alone decides nothing.
  return /\b(?:ami|amar|amr|keno|korsi|kori|nai|hoise|geche|gese|vai|bhai|apni|koren|dite|theke|pathai\w*|ekta|akta|ki|na|bole|chai)\b/iu.test(text)
    ? 'banglish' : 'en';
}

/** "How much money do I have?" The answer is a bank record, so no model is needed. @param {string} text */
export const asksBalance = (text) => /balance|ব্যালে?ন্স|(?:koto|কত)\s+(?:taka|টাকা)\s+(?:ache|ase|আছে)|(?:taka|টাকা)\s+(?:koto|কত)\s+(?:ache|ase|আছে)|how much (?:money )?(?:is|do i have)/iu.test(text);

/** A complaint about a freeze often sounds like a question. Missing it would leave a person locked out. @param {string} text */
export const complainsAboutFreeze = (text) => readKind(text) === 'UNFREEZE_REQUEST';

const RELATIVE = '(?:father|mother|dad|mom|husband|wife|son|daughter|brother|sister|uncle|aunt|friend|abbu|abba|baba|ammu|amma|ma|vai|bhai|bon|apu|bou|swami|chacha|mama|আব্বু|আব্বা|বাবা|আম্মু|আম্মা|মা|ভাই|বোন|আপু|স্বামী|স্ত্রী|বউ|চাচা|মামা|বন্ধু)';
const OTHERS = new RegExp(`(?<![\\p{L}])${RELATIVE}(?:\\s?(?:'s|er|r)|ের|র)(?![\\p{L}])|my ${RELATIVE} (?:was|got|has been|lost)`, 'iu');

/** Whose money does the writer say is gone? @param {string} text @returns {'SELF' | 'OTHER' | 'UNKNOWN'} */
export const readVictim = (text) => (OTHERS.test(text) ? 'OTHER' : /\bmy (?:own )?account|\b(?:amar|amr) (?:own |nijer )?(?:account|wallet|taka)|আমার (?:একাউন্ট|অ্যাকাউন্ট|ওয়ালেট|টাকা)/iu.test(text) ? 'SELF' : 'UNKNOWN');
