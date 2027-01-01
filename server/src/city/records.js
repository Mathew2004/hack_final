import { z } from 'zod';

/** The City's bank records, exactly as its API documents them. Amounts are whole taka. */
const cityTime = z.iso.datetime({ offset: true });
const taka = z.int().nonnegative();
const id = z.string().min(1).max(80);

export const file = z.object({ id, name: z.string() });
export const transfer = z.object({
  ref: id, at: cityTime, amount: taka, from_account: id, from_bank: z.string(), to_account: id, to_bank: z.string(),
});
export const freeze = z.object({
  freeze_id: id, account_id: id, amount: taka, kind: z.enum(['TEMPORARY', 'PERMANENT']), basis: z.string().nullable(),
  status: z.enum(['STARTING', 'ACTIVE', 'UNDER_REVIEW', 'LAPSED', 'RELEASED']),
});
const month = z.object({ month: z.string(), in: taka, out: taka, count: z.int() });
const basics = { account_id: id, bank: z.string(), type: z.string(), opened: z.iso.date(), monthly: z.array(month) };

/** The phone number is dropped here, so nothing after this point can store or log it. */
export const account = z.discriminatedUnion('view', [
  z.object({
    ...basics, view: z.literal('FULL'), customer_id: id, owner: z.string(), sim_changed: z.string().nullable(),
    balance: z.int(), freezes: z.array(freeze),
  }),
  z.object({ ...basics, view: z.literal('LIMITED'), own_freezes: z.array(freeze).default([]) }),
]);
/** @typedef {import('zod').infer<typeof account>} AccountRecord */

export const accountTransfers = z.object({
  transfers: z.array(z.object({
    ref: id, at: cityTime, dir: z.enum(['IN', 'OUT']), amount: taka, other_bank: z.string(),
    other: id.optional(), dealt_before: z.boolean().optional(),
  })),
});

export const caseId = z.object({ case_id: id });
export const started = z.object({ action_id: id, ready_at: cityTime });
export const action = z.looseObject({
  action_id: id, case_id: id, type: z.string(), started_at: cityTime, ready_at: cityTime,
  result: z.looseObject({}).nullable(),
});
export const run = z.object({
  status: z.enum(['JOINING', 'RUNNING', 'ENDED']), at: cityTime, messages: z.array(z.unknown()),
  cases: z.array(z.object({
    case_id: id, closed_at: cityTime.nullable(), outcome: z.string().nullable(),
    message_ids: z.array(id), action_ids: z.array(id), freeze_ids: z.array(id),
  })),
});

export const document = z.object({
  id, issuer: z.string(), title: z.string(), issued: z.iso.date(), effective: z.iso.date(),
  replaces: z.string().nullable(), body: z.string().nullable(), attachment: file.nullable(),
});
/** @typedef {import('zod').infer<typeof document>} CityDocument */
export const documents = z.object({ total: z.int(), documents: z.array(document) });
