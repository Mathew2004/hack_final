import { Client } from 'pg';
import { createModelClient } from './ai/openrouter.js';
import { createCityClient } from './city/client.js';
import { readConfig, readModelKey } from './config.js';
import { connectionOptions, createPool, ping } from './db/pool.js';
import { createHandlers } from './events/handlers.js';
import { createQueue } from './events/queue.js';
import { createReplay } from './events/replay.js';
import { createEventStore } from './events/store.js';
import { startWorker } from './events/worker.js';
import { createLogger } from './log.js';
import { createClientDesk } from './work/clients.js';
import { createClockSync } from './work/clock.js';
import { createCaseHandlers } from './work/handlers.js';
import { importLibrary } from './work/documents.js';

const REPLAY_MS = 30000;
/** Under one City minute at judging speed. */
const CLOCK_MS = 8000;
const STOP_MS = 10000;
const log = createLogger('worker');

process.once('uncaughtException', () => {
  log({ event: 'fatal' });
  process.exit(1);
});

async function start() {
  const { databaseUrl, city: settings, production } = readConfig();
  if (!databaseUrl) throw new Error('DATABASE_REQUIRED');
  const pool = createPool(databaseUrl, log, { allowLocal: !production, max: 12 });
  await ping(pool);
  log({ event: 'worker_db_ok' });
  if (process.argv.includes('--check')) return pool.end();
  if (!settings) throw new Error('CITY_REQUIRED');

  const { instance, dataKey } = settings;
  const city = createCityClient(settings);
  const saveEvent = createEventStore({ pool, instance, dataKey });
  const modelKey = readModelKey();
  const askModel = modelKey ? createModelClient({ key: modelKey }) : null;
  const worker = startWorker({
    queue: createQueue({ pool, instance }), log,
    handlers: { ...createHandlers({ pool, city, dataKey }), ...createCaseHandlers({ pool, city, dataKey, log, askModel }) },
  });

  const clients = createClientDesk({ pool, dataKey, askModel, log });

  // LISTEN needs its own connection. If it drops, exit and let the supervisor restart us.
  const listener = new Client(connectionOptions(databaseUrl, { allowLocal: !production }));
  listener.on('error', () => {
    log({ event: 'pool_error' });
    process.exit(1);
  });
  listener.on('notification', () => void worker.wake());
  await listener.connect();
  await listener.query('LISTEN jobs');

  const replay = createReplay({ pool, instance, city, saveEvent, log });
  const catchUp = () => replay().catch(() => log({ event: 'replay_failed', code: 'DATABASE_ERROR' }));
  const timer = setInterval(catchUp, REPLAY_MS);
  void catchUp();
  const syncClock = createClockSync({ pool, city, instance, log });
  const clockTimer = setInterval(() => void syncClock().catch(() => log({ event: 'queue_error' })), CLOCK_MS);
  void syncClock().catch(() => log({ event: 'queue_error' }));
  // For the portal and for questions. The freeze rules are already in rules/library.js.
  void importLibrary({ pool, city, dataKey }).catch(() => log({ event: 'library_failed' }));
  log({ event: 'worker_started' });

  async function shutdown() {
    log({ event: 'stopping' });
    clearInterval(timer);
    clearInterval(clockTimer);
    setTimeout(() => {
      // Unfinished jobs keep their lease and run again after it expires.
      log({ event: 'shutdown_failed' });
      process.exit(1);
    }, STOP_MS).unref();
    await Promise.all([worker.stop(), clients.stop()]);
    listener.removeAllListeners('error');
    await Promise.allSettled([listener.end(), pool.end()]);
    log({ event: 'stopped' });
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

try {
  await start();
} catch {
  log({ event: 'worker_db_failed' });
  process.exit(1);
}
