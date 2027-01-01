import { z } from 'zod';

const cityTime = z.iso.datetime({ offset: true });
const bank = z.enum(['BCB', 'DOEL', 'NEON', 'OHB', 'SKY']);

/** Every event has these. Anything else is checked by the job that uses it. */
export const envelope = z.looseObject({
  run_id: z.string().min(1).max(64),
  n: z.int().min(0).max(2147483647),
  kind: z.string().min(1).max(64),
  at: cityTime,
});
/** @typedef {import('zod').infer<typeof envelope>} CityEvent */

export const bankJoined = z.object({ bank, token: z.string().min(1) });
export const runStarted = z.object({
  starts_at: cityTime,
  ends_at: cityTime,
  seconds_per_minute: z.int().positive(),
});

const REMOVED = '[removed]';
const onlyDigits = /^[\s\p{P}]*(?:\p{Nd}[\s-]?){4,8}[\s\p{P}]*$/u;

/**
 * Remove one-time codes and registered phones before anything is stored. The worker reads
 * the original again from the City when it has to compare a code.
 * @param {CityEvent} event
 * @returns {CityEvent}
 */
export function withoutSecrets(event) {
  if (event.kind === 'CALLER_UPDATE' && event.info === 'ONE_TIME_CODE') {
    return { ...event, text: REMOVED };
  }
  if (event.kind !== 'ACTION_RESULT' || !event.result || typeof event.result !== 'object') return event;
  const result = /** @type {Record<string, unknown>} */ ({ ...event.result });
  for (const name of ['code', 'phone']) if (name in result) result[name] = REMOVED;
  // An answer does not say what was asked. A bare short number is treated as a code.
  if (typeof result.text === 'string' && onlyDigits.test(result.text)) result.text = REMOVED;
  return { ...event, result };
}
