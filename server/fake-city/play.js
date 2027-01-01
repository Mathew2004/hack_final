// Puts stories together into one run.
import { createCity } from './city.js';
import { flood, STORIES } from './stories.js';
import { createWorld } from './world.js';

/** @typedef {{ stories: string[], minutes?: number, gap?: number, flood?: number, faults?: import('./city.js').Faults, ruleChanges?: { at: number, document: string }[], connected?: string[] }} Problem */
const group = (/** @type {string[]} */ ...names) => Object.keys(STORIES).filter((id) => names.includes(STORIES[id].group));
const thefts = group('theft');

/** @type {Record<string, Problem>} */
export const PROBLEMS = {
  easy: { stories: ['takeover-split', 'late-delivery', 'opening-hours'] },
  'thefts-1': { stories: thefts.slice(0, 6) },
  'thefts-2': { stories: thefts.slice(6, 12) },
  'thefts-3': { stories: thefts.slice(12, 18) },
  'thefts-4': { stories: thefts.slice(18, 24) },
  'thefts-5': { stories: thefts.slice(24) },
  honest: { stories: [...group('innocent'), ...group('release')] },
  liars: { stories: group('liar') },
  questions: { stories: group('question') },
  // A new rule while freezes are in place, at two banks.
  'rules-change': {
    stories: ['neon-police-late', 'doel-120k', 'scanned-police-report', 'fake-officer-call', 'takeover-split', 'daughter-calls'],
    ruleChanges: [{ at: 17, document: 'NB-C17' }, { at: 24, document: 'DW-C12' }],
  },
  // Lost answers at banks that accept a second request, so a blind resend freezes the money twice.
  'lost-answers': {
    stories: ['doel-120k', 'night-desk', 'fake-officer-call', 'bcb-approval', 'money-still-moving', 'salary-frozen'],
    faults: { timeout: 0.45, timeoutLoses: 0.4, ignoreKeys: ['DOEL', 'OHB'] },
  },
  // The points of plan/FIXES.md. The first answer about every freeze is lost.
  fixes: { stories: ['doel-120k', 'daughter-calls', 'new-sim-honest-seller', 'rich-account', 'someone-elses-transfer'], faults: { firstFreeze: true } },
  // Every first freeze works, but its answer is lost. The accounts hold enough money for a second one.
  'silent-banks': {
    stories: ['rich-account', 'mixed-money', 'neon-police-late', 'bcb-approval'],
    faults: { firstFreeze: true, ignoreKeys: ['DOEL', 'OHB', 'NEON', 'BCB'] },
  },
  'banks-down': {
    stories: ['doel-120k', 'night-desk', 'slow-to-answer', 'two-victims-one-account', 'grocer-frozen-by-mistake'],
    faults: { down: [{ bank: 'DOEL', from: 3, to: 15 }, { bank: 'OHB', from: 10, to: 22 }, { bank: 'BCB', from: 4, to: 12 }] },
  },
  'bad-network': {
    stories: ['takeover-split', 'three-short-messages', 'husband-and-wife', 'honest-shop-paid', 'liar-real-transfer', 'my-own-balance'],
    faults: { duplicate: 0.5, shuffle: true, slow: 0.08, broken: 0.08 },
  },
  rush: { stories: ['money-still-moving', 'daughter-calls', 'night-desk', 'honest-shop-paid', 'thief-says-salary'], flood: 2, gap: 0 },
  // A small mixed night, close to the official test-7.
  mixed: {
    stories: ['takeover-split', 'grocer-frozen-by-mistake', 'liar-real-transfer', 'skyline-limited', 'family-quarrel', 'opening-hours', 'two-victims-one-account', 'fake-office', 'agent-cash-out', 'lottery-spam'],
    faults: { timeout: 0.15, duplicate: 0.1 }, ruleChanges: [{ at: 26, document: 'DW-C12' }],
  },
};

/**
 * @param {string} name A problem, or the id of one story
 * @param {{ secondsPerMinute?: number, seed?: number, rate?: number, key?: string, runId?: string, eventUrl?: string }} [options]
 */
export function createProblem(name, { seed = 1, eventUrl = '', ...options } = {}) {
  const problem = PROBLEMS[name] ?? (STORIES[name] && { stories: [name] });
  if (!problem) throw new Error(`There is no problem or story called "${name}".`);
  const world = createWorld(seed);
  const gap = problem.gap ?? Math.min(2, 16 / problem.stories.length);
  problem.stories.forEach((id, i) => {
    world.begin(1 + Math.round(i * gap), id);
    STORIES[id].build(world);
  });
  if (problem.flood) flood(world, problem.flood);
  return createCity({
    world, eventUrl, minutes: problem.minutes ?? 75, connected: problem.connected, ruleChanges: problem.ruleChanges,
    faults: { seed: seed * 31 + 7, ...problem.faults }, ...options,
  });
}
