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

/** Stands where a code, a phone or a possible code was. */
export const REMOVED = '[removed]';
const onlyDigits = /^[\s\p{P}]*(?:\p{Nd}[\s-]?){4,8}[\s\p{P}]*$/u;

/**
 * Remove one-time codes and registered phones before anything is stored. The worker reads the
 * original again from the City when it has to compare a code, or when a short number that we
 * removed turns out to be an amount.
 * @param {CityEvent} event
 * @param {string} [asked] what the action asked for, when we know the action
 * @returns {CityEvent}
 */
export function withoutSecrets(event, asked) {
  if (event.kind === 'CALLER_UPDATE' && event.info === 'ONE_TIME_CODE') {
    return { ...event, text: REMOVED };
  }
  if (event.kind !== 'ACTION_RESULT' || !event.result || typeof event.result !== 'object') return event;
  const result = /** @type {Record<string, unknown>} */ ({ ...event.result });
  for (const name of ['code', 'phone']) if (name in result) result[name] = REMOVED;
  // Without the action, a bare short number may be a code.
  const secret = asked ? asked === 'ONE_TIME_CODE' : onlyDigits.test(String(result.text));
  if (typeof result.text === 'string' && secret) result.text = REMOVED;
  return { ...event, result };
}
