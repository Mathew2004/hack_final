import { Client } from 'pg';
import { createCityClient } from './city/client.js';
import { readConfig } from './config.js';
import { createPool, ping, poolOptions } from './db/pool.js';
import { createHandlers } from './events/handlers.js';
import { createQueue } from './events/queue.js';
import { createReplay } from './events/replay.js';
import { createEventStore } from './events/store.js';
import { startWorker } from './events/worker.js';
import { createLogger } from './log.js';

const REPLAY_MS = 30000;
const STOP_MS = 10000;
const log = createLogger('worker');

process.once('uncaughtException', () => {
  log({ event: 'fatal' });
  process.exit(1);
});

async function start() {
  const { databaseUrl, city: settings } = readConfig();
  if (!databaseUrl) throw new Error('DATABASE_REQUIRED');
  const pool = createPool(databaseUrl, log);
  await ping(pool);
  log({ event: 'worker_db_ok' });
  if (process.argv.includes('--check')) return pool.end();
  if (!settings) throw new Error('CITY_REQUIRED');

  const { instance, dataKey } = settings;
  const city = createCityClient(settings);
  const saveEvent = createEventStore({ pool, instance, dataKey });
  const worker = startWorker({ queue: createQueue({ pool, instance }), handlers: createHandlers({ pool, city, dataKey }), log });

  // LISTEN needs its own connection. If it drops, exit and let the supervisor restart us.
  const listener = new Client(poolOptions(databaseUrl));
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
  log({ event: 'worker_started' });

  async function shutdown() {
    log({ event: 'stopping' });
    clearInterval(timer);
    setTimeout(() => {
      // Unfinished jobs keep their lease and run again after it expires.
      log({ event: 'shutdown_failed' });
      process.exit(1);
    }, STOP_MS).unref();
    await worker.stop();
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
