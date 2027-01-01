import { ruleSchema } from './rule.js';

/**
 * Read from the 97 documents of the library on 1 January 2027 and checked against each clause.
 * Left out on purpose: BC-M03, NB-M02, NB-C09 and DW-M02 §1, which later documents replace, and
 * FC-02, whose issuer may not issue rules (CN-01 §1).
 */
export const LIBRARY = Object.freeze([
  // Byte City Bank
  { bank: 'BCB', action: 'FREEZE', document: 'BC-M04', effective: '2026-03-01', maxAmount: 100000, proof: ['TRACE'],
    clause: '1.3 The desk may freeze up to and including 100,000 Tk on its own authority. 1.4 One case gets one freeze request per account.' },
  { bank: 'BCB', action: 'FREEZE', document: 'BC-M04', effective: '2026-03-01', minAmount: 100001, proof: ['TRACE', 'APPROVAL'],
    clause: '1.3 A larger amount needs an approval from the duty manager before the request is sent.' },
  { bank: 'BCB', action: 'RELEASE', document: 'BC-M04', effective: '2026-03-01', proof: ['ACCOUNT_CHECK', 'TRACE'],
    clause: '2.1 A release needs an account check and a trace of the payment that was frozen.' },
  // Doel Wallet
  { bank: 'DOEL', action: 'FREEZE', document: 'DW-C11', effective: '2026-10-01', maxAmount: 50000, proof: ['TRACE'], repeat: 'ADDS',
    clause: '1. One request may freeze up to 50,000 Tk. For more, send separate requests. 2. Each request needs a trace.' },
  { bank: 'DOEL', action: 'RELEASE', document: 'DW-M02', effective: '2026-05-01', proof: ['ACCOUNT_CHECK', 'STATEMENT'],
    clause: '২.১ Account check এবং গ্রাহকের বক্তব্য লাগবে।' },
  // Neon Bank
  { bank: 'NEON', action: 'FREEZE', document: 'NB-M03', effective: '2026-02-01', maxAmount: 25000, proof: ['TRACE'],
    clause: '1.2 Up to and including 25,000 Tk, a trace is enough.' },
  { bank: 'NEON', action: 'FREEZE', document: 'NB-M03', effective: '2026-02-01', minAmount: 25001, proof: ['TRACE', 'POLICE_REPORT'],
    clause: '1.3 Above 25,000 Tk, the request also needs a police report (GD copy) as a file.' },
  { bank: 'NEON', action: 'FREEZE', document: 'NB-C14', effective: '2026-12-01', proof: ['TRACE', 'STATEMENT'], minutes: 30, repeat: 'RENEWS',
    clause: '2. The request needs a trace and the caller\'s statement. 3. A temporary freeze lasts 30 minutes. Asking again on the same case renews it.' },
  { bank: 'NEON', action: 'CONFIRM', document: 'NB-C14', effective: '2026-12-01', maxAmount: 25000, proof: ['TRACE'],
    clause: '4. Up to 25,000 Tk, a trace is enough.' },
  { bank: 'NEON', action: 'CONFIRM', document: 'NB-C14', effective: '2026-12-01', minAmount: 25001, proof: ['TRACE', 'POLICE_REPORT'],
    clause: '4. Above 25,000 Tk, confirming needs the police report (GD copy).' },
  { bank: 'NEON', action: 'RELEASE', document: 'NB-M03', effective: '2026-02-01', proof: ['ACCOUNT_CHECK', 'STATEMENT'],
    clause: '2.1 A release needs an account check and the customer\'s statement of where the money came from.' },
  // Old Harbour Bank
  { bank: 'OHB', action: 'FREEZE', document: 'OH-M05', effective: '2025-11-01', proof: ['TRACE', 'ACCOUNT_CHECK'], repeat: 'ADDS',
    hours: { from: '06:00', to: '23:30' },
    clause: '1.1 A freeze request needs a trace and an account check of the receiving account. OH-C07 §৩: no NIGHT before 11:30.' },
  { bank: 'OHB', action: 'FREEZE', document: 'OH-M05', effective: '2026-10-01', proof: ['TRACE', 'ACCOUNT_CHECK'], repeat: 'ADDS',
    hours: { from: '23:30', to: '06:00' }, channel: 'NIGHT',
    clause: 'OH-C07 §২: অনুরোধে channel হিসেবে NIGHT লিখতে হবে। §৪: ভিত্তি হিসেবে OH-M05।' },
  { bank: 'OHB', action: 'RELEASE', document: 'OH-M05', effective: '2025-11-01', proof: ['ACCOUNT_CHECK', 'TRACE'],
    clause: '2.1 A release needs an account check and a trace of the frozen payment.' },
  // Skyline Bank
  { bank: 'SKY', action: 'FREEZE', document: 'SK-M01', effective: '2026-06-01', proof: ['TRACE', 'STATEMENT'],
    clause: '2.1 Send a trace and the caller\'s statement. 2.2 There is no amount limit.' },
  { bank: 'SKY', action: 'RELEASE', document: 'SK-M01', effective: '2026-06-01', proof: ['ACCOUNT_CHECK', 'STATEMENT'],
    clause: '3. Send an account check and the caller\'s statement of where the money came from.' },
].map((rule) => ruleSchema.parse(rule)));

/**
 * What is ordinary for each kind of account, from the same documents: the total received in a month
 * and the largest payment. A guide, not proof. A business is compared with its own past months only.
 * @type {Readonly<Record<string, Readonly<Record<string, readonly [month: number, largest: number]>>>>}
 */
export const ORDINARY = Object.freeze({
  BCB: { STUDENT: [20000, 10000], SALARY: [70000, 50000], PERSONAL: [70000, 50000] },
  DOEL: { STUDENT: [15000, 8000], SALARY: [60000, 45000], PERSONAL: [70000, 45000], AGENT: [65000, 9000] },
  NEON: { STUDENT: [20000, 7500], SALARY: [80000, 45000], PERSONAL: [60000, 45000] },
  OHB: { STUDENT: [15000, 7000], SALARY: [60000, 50000], PERSONAL: [60000, 45000] },
  SKY: { STUDENT: [15000, 7000], SALARY: [60000, 50000], PERSONAL: [85000, 45000] },
});
