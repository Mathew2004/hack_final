import { sql } from 'drizzle-orm';
import {
  bigint, boolean, customType, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp,
  unique, uuid,
} from 'drizzle-orm/pg-core';

const bytea = /** @type {typeof customType<{ data: Buffer }>} */ (customType)({ dataType: () => 'bytea' });
/** @param {string} name */
const time = (name) => timestamp(name, { withTimezone: true });

// GONE: the City no longer knows this run, for example after its container was replaced.
export const runStatus = pgEnum('run_status', ['JOINING', 'RUNNING', 'ENDED', 'GONE']);
export const connectionStatus = pgEnum('connection_status', ['PENDING', 'CONNECTED', 'FAILED']);
export const jobStatus = pgEnum('job_status', ['READY', 'RUNNING', 'DONE', 'FAILED']);

/** The City reuses R-1, so every other table points at our own id. */
export const runs = pgTable('runs', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  instance: text('instance').notNull(),
  cityRunId: text('city_run_id').notNull(),
  // Goes up when the same City run id comes back with new bank tokens (events/store.js).
  generation: integer('generation').notNull().default(1),
  status: runStatus('status').notNull().default('JOINING'),
  startsAt: time('starts_at'),
  endsAt: time('ends_at'),
  secondsPerMinute: integer('seconds_per_minute'),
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
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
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
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  runId: runId(),
  eventId: bigint('event_id', { mode: 'number' }).references(() => events.id).unique(),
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

/** What we asked the City to do. V3 §5 adds the case, amount, key and status before the first send. */
export const actions = pgTable('actions', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  runId: runId(),
  type: text('type').notNull(),
  request: jsonb('request').notNull(),
  cityActionId: text('city_action_id'),
}, (t) => [unique('actions_run_id_city_action_id').on(t.runId, t.cityActionId)]);
