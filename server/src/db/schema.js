import { sql } from 'drizzle-orm';
import {
  bigint, boolean, customType, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey, text, timestamp,
  unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

const bytea = /** @type {typeof customType<{ data: Buffer }>} */ (customType)({ dataType: () => 'bytea' });
/** @param {string} name */
const time = (name) => timestamp(name, { withTimezone: true });
/** Whole taka, exact. @param {string} name */
const taka = (name) => bigint(name, { mode: 'bigint' });
const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();

// GONE: the City no longer knows this run, for example after its container was replaced.
export const runStatus = pgEnum('run_status', ['JOINING', 'RUNNING', 'ENDED', 'GONE']);
export const connectionStatus = pgEnum('connection_status', ['PENDING', 'CONNECTED', 'FAILED']);
export const jobStatus = pgEnum('job_status', ['READY', 'RUNNING', 'DONE', 'FAILED']);
// ACCEPTED means the City took the request. Only DONE and REJECTED are results (V3 §5).
export const actionStatus = pgEnum('action_status', ['PLANNED', 'SENT', 'UNKNOWN', 'ACCEPTED', 'DONE', 'REJECTED', 'CANCELLED']);
export const caseStatus = pgEnum('case_status', ['OPEN', 'CLOSING', 'CLOSED']);
export const holdStatus = pgEnum('hold_status', ['STARTING', 'ACTIVE', 'UNDER_REVIEW', 'LAPSED', 'RELEASED']);
export const bankStatus = pgEnum('bank_status', ['NEW', 'PENDING', 'APPROVED', 'SUSPENDED']);
export const userStatus = pgEnum('user_status', ['PENDING', 'APPROVED', 'SUSPENDED']);
export const userRole = pgEnum('user_role', ['ADMIN', 'OFFICER', 'CLIENT']);

/** The City reuses R-1, so every other table points at our own id. */
export const runs = pgTable('runs', {
  id: id(),
  instance: text('instance').notNull(),
  cityRunId: text('city_run_id').notNull(),
  // Goes up when the same City run id comes back with new bank tokens (events/store.js).
  generation: integer('generation').notNull().default(1),
  status: runStatus('status').notNull().default('JOINING'),
  startsAt: time('starts_at'),
  endsAt: time('ends_at'),
  secondsPerMinute: integer('seconds_per_minute'),
  // What the City's clock showed when we last asked, and when that was (work/clock.js).
  clockAt: time('clock_at'),
  clockSeenAt: time('clock_seen_at'),
  createdAt: time('created_at').notNull().defaultNow(),
}, (t) => [unique('runs_instance_city_run_id').on(t.instance, t.cityRunId, t.generation)]);

const runId = () => bigint('run_id', { mode: 'number' }).notNull().references(() => runs.id);

export const bankConnections = pgTable('bank_connections', {
  runId: runId(),
  bank: text('bank').notNull(),
  status: connectionStatus('status').notNull().default('PENDING'),
  connectedAt: time('connected_at'),
}, (t) => [primaryKey({ columns: [t.runId, t.bank] })]);

export const events = pgTable('events', {
  id: id(),
  runId: runId(),
  n: integer('n').notNull(),
  kind: text('kind').notNull(),
  cityAt: time('city_at').notNull(),
  // AES-256-GCM. One-time codes and registered phones are removed before encryption.
  payload: bytea('payload').notNull(),
  fingerprint: text('fingerprint').notNull(),
  // The same number arrived again with different content.
  conflict: boolean('conflict').notNull().default(false),
  receivedAt: time('received_at').notNull().defaultNow(),
}, (t) => [unique('events_run_id_n').on(t.runId, t.n)]);

export const jobs = pgTable('jobs', {
  id: id(),
  runId: runId(),
  eventId: bigint('event_id', { mode: 'number' }).references(() => events.id).unique(),
  // Set for our own jobs, which look at one case again.
  caseId: bigint('case_id', { mode: 'number' }),
  kind: text('kind').notNull(),
  // Jobs that share a key run one at a time, in order.
  serialKey: text('serial_key'),
  priority: integer('priority').notNull(),
  status: jobStatus('status').notNull().default('READY'),
  runAt: time('run_at').notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  leaseId: uuid('lease_id'),
  leasedUntil: time('leased_until'),
  error: text('error'),
  createdAt: time('created_at').notNull().defaultNow(),
  finishedAt: time('finished_at'),
}, (t) => [
  index('jobs_open').on(t.priority, t.id).where(sql`${t.status} in ('READY', 'RUNNING')`),
  index('jobs_open_serial').on(t.runId, t.serialKey, t.id).where(sql`${t.status} in ('READY', 'RUNNING')`),
]);

/** One matter. `cityCaseId` is empty until the City has opened it. */
export const cases = pgTable('cases', {
  id: id(),
  runId: runId(),
  cityCaseId: text('city_case_id'),
  kind: text('kind').notNull(),
  status: caseStatus('status').notNull().default('OPEN'),
  customerId: text('customer_id').notNull(),
  // Every bank this case concerns. Nobody else may see it (portal/queries.js).
  banks: text('banks').array().notNull(),
  openedAt: time('opened_at').notNull(),
  closedAt: time('closed_at'),
  outcome: text('outcome'),
  messageToCaller: bytea('message_to_caller'),
  reportToBank: bytea('report_to_bank'),
  unsure: boolean('unsure').notNull().default(false),
  // The nearest City deadline, such as a hold that is about to expire.
  urgentAt: time('urgent_at'),
  // The figures and the latest decision for the portal. Amounts are decimal strings.
  summary: jsonb('summary'),
}, (t) => [unique('cases_run_id_city_case_id').on(t.runId, t.cityCaseId), index('cases_customer').on(t.runId, t.customerId)]);

const caseId = () => bigint('case_id', { mode: 'number' }).references(() => cases.id);

export const messages = pgTable('messages', {
  id: id(),
  runId: runId(),
  cityMessageId: text('city_message_id').notNull(),
  caseId: caseId(),
  bank: text('bank').notNull(),
  customerId: text('customer_id').notNull(),
  accounts: text('accounts').array().notNull(),
  // Encrypted: { text, name }.
  content: bytea('content').notNull(),
  reading: jsonb('reading'),
  fileIds: text('file_ids').array().notNull().default([]),
  // The City knows that this message belongs to the case.
  attached: boolean('attached').notNull().default(false),
  reply: bytea('reply'),
  replyTries: integer('reply_tries').notNull().default(0),
  repliedAt: time('replied_at'),
  cityAt: time('city_at').notNull(),
}, (t) => [unique('messages_run_id_city_message_id').on(t.runId, t.cityMessageId)]);

/** An answer to something we asked. Only a claim. */
export const statements = pgTable('statements', {
  id: id(),
  runId: runId(),
  caseId: caseId().notNull(),
  messageId: bigint('message_id', { mode: 'number' }).references(() => messages.id),
  evidenceId: text('evidence_id').notNull(),
  info: text('info').notNull(),
  content: bytea('content').notNull(),
  reading: jsonb('reading'),
  fileIds: text('file_ids').array().notNull(),
  cityAt: time('city_at').notNull(),
}, (t) => [unique('statements_run_id_evidence_id').on(t.runId, t.evidenceId)]);

/** The latest bank record of an account. The phone number is never stored. */
export const accounts = pgTable('accounts', {
  runId: runId(),
  accountId: text('account_id').notNull(),
  bank: text('bank').notNull(),
  record: jsonb('record').notNull(),
  readAt: time('read_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.runId, t.accountId] })]);

export const transfers = pgTable('transfers', {
  runId: runId(),
  ref: text('ref').notNull(),
  at: time('at').notNull(),
  amount: taka('amount').notNull(),
  // CASH, or empty when the bank does not show the other account.
  fromAccount: text('from_account'),
  toAccount: text('to_account'),
  fromBank: text('from_bank').notNull(),
  toBank: text('to_bank').notNull(),
}, (t) => [
  primaryKey({ columns: [t.runId, t.ref] }),
  index('transfers_from').on(t.runId, t.fromAccount), index('transfers_to').on(t.runId, t.toAccount),
]);

/** One verified stolen debit. It belongs to one case, however many people report it. */
export const thefts = pgTable('thefts', {
  id: id(),
  runId: runId(),
  caseId: caseId().notNull(),
  transferRef: text('transfer_ref').notNull(),
  victimCustomer: text('victim_customer').notNull(),
  victimAccount: text('victim_account').notNull(),
  amount: taka('amount').notNull(),
  // False again if the claim turns out not to be a theft.
  credible: boolean('credible').notNull().default(true),
  // Accounts that its money reached, so that another victim's case can find it.
  trail: text('trail').array().notNull().default([]),
}, (t) => [unique('thefts_run_id_transfer_ref').on(t.runId, t.transferRef)]);

/**
 * Everything we ask the City to do. An open freeze request is also the reservation of its amount,
 * so the two can never disagree (V3 §3).
 */
export const actions = pgTable('actions', {
  id: id(),
  runId: runId(),
  caseId: caseId(),
  type: text('type').notNull(),
  request: jsonb('request').notNull(),
  // One logical operation. Planning it again changes nothing.
  opKey: text('op_key'),
  // The same key goes with every resend of this identical request.
  idempotencyKey: uuid('idempotency_key').notNull().defaultRandom(),
  status: actionStatus('status').notNull().default('PLANNED'),
  cityActionId: text('city_action_id'),
  readyAt: time('ready_at'),
  tries: integer('tries').notNull().default(0),
  nextTryAt: time('next_try_at'),
  sentAt: time('sent_at'),
  // Never holds a code or a phone number.
  result: jsonb('result'),
  // For a freeze: { allocations: [{ theftId, amount }], minutes }. Amounts are decimal strings.
  plan: jsonb('plan'),
  ruleVersion: integer('rule_version'),
  createdAt: time('created_at').notNull().defaultNow(),
}, (t) => [
  unique('actions_run_id_city_action_id').on(t.runId, t.cityActionId),
  unique('actions_run_id_op_key').on(t.runId, t.opKey), index('actions_case').on(t.caseId),
]);

/** One row for each freeze ID, with the amount the bank shows (V3 §5). */
export const holds = pgTable('holds', {
  id: id(),
  runId: runId(),
  freezeId: text('freeze_id').notNull(),
  // The case that asked for it. Empty for a freeze from an earlier shift.
  caseId: caseId(),
  accountId: text('account_id').notNull(),
  amount: taka('amount').notNull(),
  permanent: boolean('permanent').notNull(),
  status: holdStatus('status').notNull(),
  basis: text('basis'),
  acceptedAt: time('accepted_at'),
  expiresAt: time('expires_at'),
}, (t) => [unique('holds_run_id_freeze_id').on(t.runId, t.freezeId)]);

/** How one hold is split between thefts. The parts never exceed the hold. */
export const allocations = pgTable('allocations', {
  holdId: bigint('hold_id', { mode: 'number' }).notNull().references(() => holds.id),
  theftId: bigint('theft_id', { mode: 'number' }).notNull().references(() => thefts.id),
  amount: taka('amount').notNull(),
}, (t) => [primaryKey({ columns: [t.holdId, t.theftId] })]);

/** The audit journal. Rows are added in the same transaction as the change, and never edited. */
export const steps = pgTable('steps', {
  id: id(),
  runId: runId(),
  caseId: caseId(),
  cityAt: time('city_at').notNull(),
  at: time('at').notNull().defaultNow(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  result: text('result'),
  reason: text('reason'),
  documents: text('documents').array().notNull().default([]),
  evidence: text('evidence').array().notNull().default([]),
  doubts: text('doubts').array().notNull().default([]),
  // Only these banks may read the step. None means the admin only.
  banks: text('banks').array().notNull().default([]),
  // The same key is written once for a case, so a repeated look adds nothing.
  key: text('key'),
}, (t) => [uniqueIndex('steps_case_key').on(t.caseId, t.key)]);

export const llmCalls = pgTable('llm_calls', {
  id: id(),
  // Empty for a report from the client portal, which has no run.
  runId: bigint('run_id', { mode: 'number' }).references(() => runs.id),
  caseId: caseId(),
  reportId: bigint('report_id', { mode: 'number' }).references(() => reports.id),
  messageId: bigint('message_id', { mode: 'number' }).references(() => messages.id),
  task: text('task').notNull(),
  model: text('model').notNull(),
  ok: boolean('ok').notNull(),
  tokensIn: integer('tokens_in').notNull().default(0),
  tokensOut: integer('tokens_out').notNull().default(0),
  // US dollars.
  cost: numeric('cost', { precision: 12, scale: 8 }).notNull().default('0'),
  ms: integer('ms').notNull(),
  at: time('at').notNull().defaultNow(),
}, (t) => [index('llm_calls_case').on(t.caseId), index('llm_calls_run').on(t.runId)]);

/** The library has no run. A document that arrives during a run belongs to that run only. */
export const documents = pgTable('documents', {
  id: id(),
  runId: bigint('run_id', { mode: 'number' }).references(() => runs.id),
  cityId: text('city_id').notNull(),
  issuer: text('issuer').notNull(),
  title: text('title').notNull(),
  issued: text('issued').notNull(),
  effective: text('effective').notNull(),
  replaces: text('replaces'),
  // Empty for a PDF whose text has not been read yet.
  body: text('body'),
  hash: text('hash').notNull(),
}, (t) => [unique('documents_run_id_city_id').on(t.runId, t.cityId).nullsNotDistinct()]);

/** What changed at one bank during one run. */
export const bankRules = pgTable('bank_rules', {
  runId: runId(),
  bank: text('bank').notNull(),
  // Goes up with every change. A planned freeze with an older version is never sent.
  version: integer('version').notNull().default(0),
  withdrawn: text('withdrawn').array().notNull().default([]),
  // Checked rules from the new documents, in the shape of rules/rule.js.
  added: jsonb('added').notNull().default([]),
}, (t) => [primaryKey({ columns: [t.runId, t.bank] })]);

export const banks = pgTable('banks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  status: bankStatus('status').notNull().default('NEW'),
});

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull(),
  // Only clients give one. It is hidden from the model like any other name.
  name: text('name'),
  // Empty for the admin. For a client it is the bank they say they use, which nobody has checked.
  bank: text('bank').references(() => banks.id),
  status: userStatus('status').notNull().default('PENDING'),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const sessions = pgTable('sessions', {
  // A hash, so a copy of this table opens nothing.
  tokenHash: text('token_hash').primaryKey(),
  userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id),
  expiresAt: time('expires_at').notNull(),
});

/** Written by a bank to help answer questions. The rule code never reads this table. */
export const notices = pgTable('notices', {
  id: id(),
  bank: text('bank').notNull().references(() => banks.id),
  body: text('body').notNull(),
  updatedAt: time('updated_at').notNull().defaultNow(),
});

/**
 * A case that a client opened in our own portal. The City does not know it, so it can never lead to
 * a freeze, and it stays apart from `cases`.
 */
export const reports = pgTable('reports', {
  id: id(),
  userId: bigint('user_id', { mode: 'number' }).notNull().references(() => users.id),
  bank: text('bank').notNull().references(() => banks.id),
  title: bytea('title').notNull(),
  // The browser makes it, so a repeated click opens one report.
  key: uuid('key').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
}, (t) => [unique('reports_user_id_key').on(t.userId, t.key), index('reports_bank').on(t.bank)]);

/** What the client wrote, and our answers. Rows are added, and the text is never edited. */
export const reportMessages = pgTable('report_messages', {
  id: id(),
  reportId: bigint('report_id', { mode: 'number' }).notNull().references(() => reports.id),
  fromClient: boolean('from_client').notNull(),
  content: bytea('content').notNull(),
  key: uuid('key').notNull().defaultRandom(),
  createdAt: time('created_at').notNull().defaultNow(),
  // For a client's message: what we understood, and the work on its answer.
  reading: jsonb('reading'),
  tries: integer('tries').notNull().default(0),
  leasedUntil: time('leased_until'),
  answeredAt: time('answered_at'),
  // For an answer: why we said it, for the bank and the admin.
  reason: text('reason'),
  documents: text('documents').array().notNull().default([]),
  doubts: text('doubts').array().notNull().default([]),
}, (t) => [
  unique('report_messages_report_id_key').on(t.reportId, t.key),
  index('report_messages_open').on(t.id).where(sql`${t.fromClient} and ${t.answeredAt} is null`),
]);
