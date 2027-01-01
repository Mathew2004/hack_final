/**
 * What callers read, in the language they wrote in. Fixed sentences with verified amounts: they cost
 * nothing, never promise a refund, and never name an account, a person or another caller.
 *
 * @typedef {'bn' | 'banglish' | 'en'} Language
 * @typedef {'CASHED' | 'MOVED' | 'NOT_ENOUGH' | 'NO_PROOF' | 'UNVERIFIED'} Why why money could not be protected
 */

/** @param {bigint | string | number} value */
export const taka = (value) => `${String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',')} Tk`;

/** @type {Record<Why, Record<Language, string>>} */
const WHY = {
  CASHED: {
    en: 'it had already been taken out as cash', banglish: 'taka ta age-i cash kore tule neya hoyeche',
    bn: 'টাকাটা আগেই নগদ তুলে নেওয়া হয়েছে',
  },
  MOVED: {
    en: 'it moved on before a freeze could start', banglish: 'freeze shuru howar age-i taka shore geche',
    bn: 'ফ্রিজ শুরু হওয়ার আগেই টাকা সরে গেছে',
  },
  NOT_ENOUGH: {
    en: 'the bank records do not show clearly enough that the account holding it is involved',
    banglish: 'je account-e taka ache sheta jorito, bank record-e ta jothesto porishkar na',
    bn: 'যে অ্যাকাউন্টে টাকা আছে সেটি জড়িত কি না, ব্যাংকের রেকর্ডে তা যথেষ্ট পরিষ্কার নয়',
  },
  NO_PROOF: {
    en: 'the bank\'s rule asks for proof that we do not have', banglish: 'bank-er niyom-e je proman lage ta amader kache nei',
    bn: 'ব্যাংকের নিয়মে যে প্রমাণ লাগে তা আমাদের কাছে নেই',
  },
  UNVERIFIED: {
    en: 'we could not confirm that the freeze worked', banglish: 'freeze kaj koreche kina amra nishchit hote parini',
    bn: 'ফ্রিজ কাজ করেছে কি না আমরা নিশ্চিত হতে পারিনি',
  },
};
/** @type {Record<Language, string>} */
const NEXT = {
  en: 'Your bank will tell you the next steps. Please also file a police report. Never share your PIN or one-time code.',
  banglish: 'Porer dhap apnar bank janabe. Thanay ekta GD-o korun. PIN ba OTP kauke diben na.',
  bn: 'পরের ধাপ আপনার ব্যাংক জানাবে। থানায় একটি জিডিও করুন। পিন বা ওটিপি কাউকে দেবেন না।',
};

/**
 * @param {Language} language
 * @param {{ loss: bigint, frozen: bigint, returned: bigint, why: Why }} facts
 */
export function theftMessage(language, { loss, frozen, returned, why }) {
  const rest = loss - frozen - returned;
  /** @type {Record<Language, (string | false)[]>} */
  const parts = {
    en: [
      `We checked the bank records and confirmed that ${taka(loss)} was taken from your account.`,
      frozen > 0n && `${taka(frozen)} is now frozen, so it cannot be moved. A freeze is not a refund yet.`,
      returned > 0n && `${taka(returned)} has already come back to your account.`,
      rest > 0n && `We could not protect ${frozen + returned > 0n ? `the other ${taka(rest)}` : 'the money'}, because ${WHY[why].en}.`,
    ],
    banglish: [
      `Amra bank record milie dekhechi: apnar account theke ${taka(loss)} neya hoyeche.`,
      frozen > 0n && `${taka(frozen)} ekhon freeze kora ache, keu shorate parbe na. Tobe freeze mane ekhoni taka ferot na.`,
      returned > 0n && `${taka(returned)} apnar account-e ferot esheche.`,
      rest > 0n && `${frozen + returned > 0n ? `Baki ${taka(rest)}` : 'Taka ta'} amra bachate parini, karon ${WHY[why].banglish}.`,
    ],
    bn: [
      `আমরা ব্যাংকের রেকর্ড মিলিয়ে দেখেছি: আপনার অ্যাকাউন্ট থেকে ${taka(loss)} নেওয়া হয়েছে।`,
      frozen > 0n && `${taka(frozen)} এখন ফ্রিজ করা আছে, কেউ সরাতে পারবে না। তবে ফ্রিজ মানে এখনই টাকা ফেরত নয়।`,
      returned > 0n && `${taka(returned)} আপনার অ্যাকাউন্টে ফেরত এসেছে।`,
      rest > 0n && `${frozen + returned > 0n ? `বাকি ${taka(rest)}` : 'টাকাটা'} আমরা বাঁচাতে পারিনি, কারণ ${WHY[why].bn}।`,
    ],
  };
  return [...parts[language].filter(Boolean), NEXT[language]].join(' ');
}

/** @satisfies {Record<string, Record<Language, string>>} */
const TEXTS = {
  DISPUTE: {
    en: 'This looks like a disagreement with a seller, not a theft, so we cannot freeze anyone\'s money for it. Please contact the seller, and your bank\'s complaints desk if that does not help.',
    banglish: 'Eta bikretar shathe jhamela mone hocche, churi na. Tai karo taka freeze kora jabe na. Age bikretar shathe kotha bolun, kaj na hole bank-er complaint desk-e janan.',
    bn: 'এটি বিক্রেতার সঙ্গে বিরোধ বলে মনে হচ্ছে, চুরি নয়। তাই কারও টাকা ফ্রিজ করা যাবে না। আগে বিক্রেতার সঙ্গে কথা বলুন, কাজ না হলে ব্যাংকের অভিযোগ ডেস্কে জানান।',
  },
  MISTAKE: {
    en: 'The records show a payment that you made yourself, with a wrong number or amount. That is not a theft, so we cannot freeze the other person\'s money. Please ask your bank to contact the receiver.',
    banglish: 'Record-e dekha jacche payment ta apni nijei korechen, number ba amount bhul chilo. Eta churi na, tai onno manusher taka freeze kora jabe na. Apnar bank-ke bolun receiver-er shathe jogajog korte.',
    bn: 'রেকর্ডে দেখা যাচ্ছে পেমেন্টটি আপনি নিজেই করেছেন, নম্বর বা টাকার অঙ্ক ভুল ছিল। এটি চুরি নয়, তাই অন্য মানুষের টাকা ফ্রিজ করা যাবে না। আপনার ব্যাংককে বলুন প্রাপকের সঙ্গে যোগাযোগ করতে।',
  },
  WITHDRAWN: {
    en: 'Thank you for telling us. We have closed your report, and nobody\'s money is frozen because of it. If you see a payment that you do not recognise, write to us again at once.',
    banglish: 'Janano-r jonno dhonnobad. Apnar report bondho kora hoyeche, er jonno karo taka freeze nei. Ochena kono payment dekhle shathe shathe abar janaben.',
    bn: 'জানানোর জন্য ধন্যবাদ। আপনার রিপোর্ট বন্ধ করা হয়েছে, এর জন্য কারও টাকা ফ্রিজ নেই। অচেনা কোনো পেমেন্ট দেখলে সঙ্গে সঙ্গে আবার জানাবেন।',
  },
  MISMATCH: {
    en: 'The bank record of this payment does not match your report, and the receiver is a long-running business with nothing wrong in its records. So we cannot freeze its money. Please check the amount and the payment, and contact your bank if something is still missing.',
    banglish: 'Ei payment-er bank record apnar report-er shathe mele na, ar jar kache geche shetar record-e kono shomoshsha nei. Tai tar taka freeze kora jabe na. Amount ar payment ta abar dekhun, tobuo kichu kom thakle bank-e jogajog korun.',
    bn: 'এই পেমেন্টের ব্যাংক রেকর্ড আপনার রিপোর্টের সঙ্গে মেলে না, আর যার কাছে টাকা গেছে তার রেকর্ডে কোনো সমস্যা নেই। তাই তার টাকা ফ্রিজ করা যাবে না। অঙ্ক ও পেমেন্টটি আবার দেখুন, তবুও কিছু কম থাকলে ব্যাংকে যোগাযোগ করুন।',
  },
  KNOWN_RECEIVER: {
    en: 'The records show that this payment went to someone you have paid before, and nothing else about it points to a theft. So we cannot freeze their money. If you did not make this payment, ask your bank to secure your account now and write to us again with what you know.',
    banglish: 'Record-e dekha jacche ei payment emon ekjoner kache geche jake apni age-o taka diyechen, ar churir onno kono chinho nei. Tai tar taka freeze kora jabe na. Payment ta apni na korle ekhoni bank-ke account shurokkhito korte bolun, ar ja janen likhe janan.',
    bn: 'রেকর্ডে দেখা যাচ্ছে এই পেমেন্ট এমন একজনের কাছে গেছে যাঁকে আপনি আগেও টাকা দিয়েছেন, আর চুরির অন্য কোনো চিহ্ন নেই। তাই তাঁর টাকা ফ্রিজ করা যাবে না। পেমেন্টটি আপনি না করে থাকলে এখনই ব্যাংককে অ্যাকাউন্ট সুরক্ষিত করতে বলুন এবং যা জানেন লিখে জানান।',
  },
  /** For someone who is not the owner: only that we have the report, and what to do next (CN-02 §2.3). */
  RECEIVED: {
    en: 'We received your report and we are looking into it. We cannot share anything about the account or the result, because it is not yours. Please ask the owner to contact their own bank now, to change their PIN and to file a police report.',
    banglish: 'Apnar report peyechi, amra dekhchi. Account ta apnar na, tai er kono tottho ba folafol apnake janano jabe na. Malik-ke ekhoni nijer bank-e jogajog korte, PIN bodlate ar thanay GD korte bolun.',
    bn: 'আপনার খবর পেয়েছি, আমরা দেখছি। অ্যাকাউন্টটি আপনার নয়, তাই এর কোনো তথ্য বা ফলাফল আপনাকে জানানো যাবে না। মালিককে এখনই নিজের ব্যাংকে যোগাযোগ করতে, পিন বদলাতে এবং থানায় জিডি করতে বলুন।',
  },
  NOT_FOUND: {
    en: 'We could not find a payment from your account that matches your message, so we have not frozen anything. If money is missing, please write again with the transaction ID or the exact amount and time.',
    banglish: 'Apnar message-er shathe mele emon kono payment apnar account-e paini, tai kichu freeze korini. Taka kom thakle transaction ID ba thik amount ar shomoy diye abar likhun.',
    bn: 'আপনার কথার সঙ্গে মেলে এমন কোনো পেমেন্ট আপনার অ্যাকাউন্টে পাইনি, তাই কিছু ফ্রিজ করিনি। টাকা কম থাকলে ট্রানজেকশন আইডি বা সঠিক অঙ্ক ও সময় দিয়ে আবার লিখুন।',
  },
  UNCLEAR: {
    en: 'We found the payment, but what we know does not show that it was a theft, so we have not frozen anyone\'s money. If someone tricked you or used your account, please write again and tell us what happened.',
    banglish: 'Payment ta peyechi, kintu eta churi kina bojha jacche na. Tai karo taka freeze korini. Keu thokiye thakle ba apnar account use kore thakle ki hoyeche likhe janan.',
    bn: 'পেমেন্টটি পেয়েছি, কিন্তু এটি চুরি কি না বোঝা যাচ্ছে না। তাই কারও টাকা ফ্রিজ করিনি। কেউ ঠকিয়ে থাকলে বা আপনার অ্যাকাউন্ট ব্যবহার করে থাকলে কী হয়েছে লিখে জানান।',
  },
  DUPLICATE: {
    en: 'We are already working on this same payment in another report. You do not need to do anything else. Your bank will tell you the result.',
    banglish: 'Ei payment niye amra age theke-i kaj korchi. Apnar ar kichu korte hobe na. Folafol bank janabe.',
    bn: 'এই পেমেন্ট নিয়ে আমরা আগে থেকেই কাজ করছি। আপনার আর কিছু করতে হবে না। ফলাফল ব্যাংক জানাবে।',
  },
  RELEASED: {
    en: 'We checked your account and lifted the freeze. You can use the money again. We are sorry for the trouble.',
    banglish: 'Apnar account dekhe freeze tule neya hoyeche. Taka abar byabohar korte parben. Oshubidhar jonno dukkhito.',
    bn: 'আপনার অ্যাকাউন্ট দেখে ফ্রিজ তুলে নেওয়া হয়েছে। টাকা আবার ব্যবহার করতে পারবেন। অসুবিধার জন্য দুঃখিত।',
  },
  RELEASED_PARTLY: {
    en: 'We checked your account and lifted part of the freeze. Another freeze on it stays for now. Your bank can explain what it needs.',
    banglish: 'Apnar account dekhe freeze-er ek ongsho tule neya hoyeche. Arekta freeze apatoto thakbe. Ki lagbe ta bank janabe.',
    bn: 'আপনার অ্যাকাউন্ট দেখে ফ্রিজের একটি অংশ তুলে নেওয়া হয়েছে। আরেকটি ফ্রিজ আপাতত থাকবে। কী লাগবে তা ব্যাংক জানাবে।',
  },
  RELEASE_REFUSED: {
    en: 'We checked your account and the freeze stays for now, because the bank records do not support lifting it. You can take proof of where the money came from to your bank.',
    banglish: 'Apnar account dekhechi. Bank record onujayi freeze ekhon tola jacche na. Taka kotha theke esheche tar proman niye bank-e jogajog korun.',
    bn: 'আপনার অ্যাকাউন্ট দেখেছি। ব্যাংকের রেকর্ড অনুযায়ী ফ্রিজ এখন তোলা যাচ্ছে না। টাকা কোথা থেকে এসেছে তার প্রমাণ নিয়ে ব্যাংকে যোগাযোগ করুন।',
  },
  RELEASE_UNSURE: {
    en: 'We could not verify your explanation from the bank records in time, so the freeze stays for now. This is not a decision against you. Please take proof of where the money came from to your bank.',
    banglish: 'Bank record theke apnar kotha shomoy moto jachai korte parini, tai freeze apatoto thakbe. Eta apnar biruddhe shiddhanto na. Taka kotha theke esheche tar proman niye bank-e jan.',
    bn: 'ব্যাংকের রেকর্ড থেকে আপনার কথা সময়মতো যাচাই করতে পারিনি, তাই ফ্রিজ আপাতত থাকবে। এটি আপনার বিরুদ্ধে সিদ্ধান্ত নয়। টাকা কোথা থেকে এসেছে তার প্রমাণ নিয়ে ব্যাংকে যান।',
  },
  NO_FREEZE: {
    en: 'We checked your own accounts at the connected banks and found no fraud freeze on them. If a payment still fails, please contact your bank.',
    banglish: 'Apnar nijer account gulo dekhechi, kono fraud freeze nei. Tobuo payment na hole bank-e jogajog korun.',
    bn: 'আপনার নিজের অ্যাকাউন্টগুলো দেখেছি, কোনো ফ্রড ফ্রিজ নেই। তবুও পেমেন্ট না হলে ব্যাংকে যোগাযোগ করুন।',
  },
  SPAM: {
    en: 'This message does not need any action from us.', banglish: 'Ei message-e amader kichu korar nei.',
    bn: 'এই বার্তায় আমাদের কিছু করার নেই।',
  },
  THANKS: {
    en: 'Thank you for writing to us. If you ever see a payment that you did not make, tell us at once.',
    banglish: 'Apnake dhonnobad. Kokhono nijer na kora payment dekhle shathe shathe janaben.',
    bn: 'আপনাকে ধন্যবাদ। কখনো নিজের না করা পেমেন্ট দেখলে সঙ্গে সঙ্গে জানাবেন।',
  },
  PRIVATE: {
    en: 'We cannot share information about an account that is not yours.',
    banglish: 'Apnar nijer na emon account-er kono tottho amra dite pari na.',
    bn: 'আপনার নিজের নয় এমন অ্যাকাউন্টের কোনো তথ্য আমরা দিতে পারি না।',
  },
  /** For a report in the client portal. We saw no bank record, so these claim nothing about one. */
  REPORT_THEFT: {
    en: 'We saved your report, and your bank\'s fraud officers can read it here. This page cannot freeze money. Please also report it in your bank\'s own app or helpline right now, because a freeze can only start there. Change your PIN, and never share your PIN or one-time code.',
    banglish: 'Apnar report shongrokkhon kora hoyeche, apnar bank-er fraud officer-ra eta porte parben. Ei page theke taka freeze kora jay na. Ekhoni bank-er nijer app ba helpline-eo janan, karon freeze shudhu shekhan thekei shuru hote pare. PIN bodlan, ar PIN ba OTP kauke diben na.',
    bn: 'আপনার রিপোর্ট সংরক্ষণ করা হয়েছে, আপনার ব্যাংকের ফ্রড অফিসাররা এটি পড়তে পারবেন। এই পেজ থেকে টাকা ফ্রিজ করা যায় না। এখনই ব্যাংকের নিজস্ব অ্যাপ বা হেল্পলাইনেও জানান, কারণ ফ্রিজ শুধু সেখান থেকেই শুরু হতে পারে। পিন বদলান, আর পিন বা ওটিপি কাউকে দেবেন না।',
  },
  REPORT_ASK_ID: {
    en: 'If you have the transaction ID, please write it here. It helps the officers find the payment.',
    banglish: 'Transaction ID thakle ekhane likhun. Officer-ra tate payment ta khuje pabe.',
    bn: 'ট্রানজেকশন আইডি থাকলে এখানে লিখুন। এতে অফিসাররা পেমেন্টটি খুঁজে পাবেন।',
  },
  REPORT_FREEZE: {
    en: 'We saved your request, and your bank\'s fraud officers can read it here. This page cannot check or lift a freeze, because it cannot prove that the account is yours. Please write from your bank\'s own app, and have proof ready of where the money came from.',
    banglish: 'Apnar onurodh shongrokkhon kora hoyeche, apnar bank-er fraud officer-ra eta porte parben. Ei page freeze dekhte ba tulte pare na, karon account ta apnar kina ekhane proman kora jay na. Bank-er nijer app theke likhun, ar taka kotha theke esheche tar proman shathe rakhun.',
    bn: 'আপনার অনুরোধ সংরক্ষণ করা হয়েছে, আপনার ব্যাংকের ফ্রড অফিসাররা এটি পড়তে পারবেন। এই পেজ ফ্রিজ দেখতে বা তুলতে পারে না, কারণ অ্যাকাউন্টটি আপনার কি না এখানে প্রমাণ করা যায় না। ব্যাংকের নিজস্ব অ্যাপ থেকে লিখুন, আর টাকা কোথা থেকে এসেছে তার প্রমাণ সঙ্গে রাখুন।',
  },
  REPORT_MISTAKE: {
    en: 'This sounds like a payment that you made yourself with a wrong number or amount. That is not a theft, so nobody\'s money can be frozen for it. Please ask your bank to contact the receiver. If someone tricked you, tell us what happened.',
    banglish: 'Mone hocche payment ta apni nijei korechen, number ba amount bhul chilo. Eta churi na, tai karo taka freeze kora jabe na. Bank-ke bolun receiver-er shathe jogajog korte. Keu thokiye thakle ki hoyeche likhun.',
    bn: 'মনে হচ্ছে পেমেন্টটি আপনি নিজেই করেছেন, নম্বর বা টাকার অঙ্ক ভুল ছিল। এটি চুরি নয়, তাই কারও টাকা ফ্রিজ করা যাবে না। ব্যাংককে বলুন প্রাপকের সঙ্গে যোগাযোগ করতে। কেউ ঠকিয়ে থাকলে কী হয়েছে লিখুন।',
  },
  REPORT_WITHDRAWN: {
    en: 'Thank you for telling us. We noted here that it was not a theft. If you also reported it to your bank, please tell them too.',
    banglish: 'Janano-r jonno dhonnobad. Eta churi chilo na, amra ekhane likhe rekhechi. Bank-eo report kore thakle tader-o janan.',
    bn: 'জানানোর জন্য ধন্যবাদ। এটি চুরি ছিল না, আমরা এখানে লিখে রেখেছি। ব্যাংকেও রিপোর্ট করে থাকলে তাদেরও জানান।',
  },
  REPORT_ACCOUNT: {
    en: 'This page cannot show balances or other account details, because it cannot prove whose account it is. Please look in your bank\'s own app.',
    banglish: 'Ei page balance ba account-er kono tottho dekhate pare na, karon account ta kar ekhane proman kora jay na. Bank-er nijer app-e dekhun.',
    bn: 'এই পেজ ব্যালেন্স বা অ্যাকাউন্টের কোনো তথ্য দেখাতে পারে না, কারণ অ্যাকাউন্টটি কার তা এখানে প্রমাণ করা যায় না। ব্যাংকের নিজস্ব অ্যাপে দেখুন।',
  },
  REPORT_UNCLEAR: {
    en: 'We saved your message, but we are not sure what happened. Did money leave your account without your permission, or did someone trick you into sending it? Please write what happened, the amount and the time.',
    banglish: 'Apnar message peyechi, kintu ki hoyeche thik bujhini. Apnar onumoti chara taka geche, naki keu thokiye pathate baddho koreche? Ki hoyeche, koto taka ar kokhon, likhun.',
    bn: 'আপনার বার্তা পেয়েছি, কিন্তু কী হয়েছে ঠিক বুঝিনি। আপনার অনুমতি ছাড়া টাকা গেছে, নাকি কেউ ঠকিয়ে পাঠাতে বাধ্য করেছে? কী হয়েছে, কত টাকা আর কখন, লিখুন।',
  },
  NO_ANSWER: {
    en: 'We do not have a confirmed answer to this. Please contact your bank\'s help desk.',
    banglish: 'Er nishchit uttor amader kache nei. Apnar bank-er help desk-e jogajog korun.',
    bn: 'এর নিশ্চিত উত্তর আমাদের কাছে নেই। আপনার ব্যাংকের হেল্প ডেস্কে যোগাযোগ করুন।',
  },
};
/** @typedef {keyof typeof TEXTS} TextName */

/** @param {TextName} name @param {Language} language */
export const words = (name, language) => TEXTS[name][language];

/** For the owner only. @param {Language} language @param {{ id: string, balance: bigint, frozen: bigint }[]} accounts */
export const balanceMessage = (language, accounts) => accounts.map(({ id, balance, frozen }) => ({
  en: `Your account ${id} has ${taka(balance)}${frozen > 0n ? `. ${taka(frozen)} of it is frozen` : ''}.`,
  banglish: `Apnar ${id} account-e ${taka(balance)} ache${frozen > 0n ? `. Er moddhe ${taka(frozen)} freeze kora` : ''}.`,
  bn: `আপনার ${id} অ্যাকাউন্টে ${taka(balance)} আছে${frozen > 0n ? `। এর মধ্যে ${taka(frozen)} ফ্রিজ করা` : ''}।`,
}[language])).join(' ');
