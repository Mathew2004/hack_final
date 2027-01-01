import { z } from 'zod';
import { file, transfer, document } from './records.js';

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

const texts = { text: z.string(), attachments: z.array(file).default([]) };
export const messageEvent = z.object({
  ...texts, id: z.string().min(1), at: cityTime, bank, transfer_ref: z.string().nullable().default(null),
  customer: z.object({ id: z.string().min(1), name: z.string(), accounts: z.array(z.string()) }),
});
export const callerUpdate = z.object({
  ...texts, at: cityTime, message_id: z.string(), info: z.string(), evidence_id: z.string().min(1),
});
/** Every kind of result, because the event does not say which action it belongs to. */
export const actionResult = z.object({
  action_id: z.string().min(1),
  result: z.looseObject({
    status: z.string().optional(), reason: z.string().optional(), evidence_id: z.string().optional(),
    text: z.string().optional(), attachments: z.array(file).optional(), freeze_id: z.string().optional(),
    kind: z.enum(['TEMPORARY', 'PERMANENT']).optional(), renewed: z.boolean().optional(),
    ends_at: cityTime.optional(), amount: z.int().optional(), account_id: z.string().optional(),
    requests: z.array(z.looseObject({
      account_id: z.string(), amount: z.int(), status: z.string(), reason: z.string().optional(), freeze_id: z.string().optional(),
      kind: z.enum(['TEMPORARY', 'PERMANENT']).optional(), renewed: z.boolean().optional(),
    })).optional(),
  }),
});
/** @typedef {import('zod').infer<typeof actionResult>['result']} ActionResult */
export const transferSeen = z.object({ account_id: z.string(), transfer: z.looseObject({ ref: transfer.shape.ref }) });
export const freezeLapsed = z.object({ freeze_id: z.string(), account_id: z.string() });
export const ruleChange = z.object({
  bank, withdrawn: z.string().nullable(), document, freezes_under_review: z.array(z.string()).default([]),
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
