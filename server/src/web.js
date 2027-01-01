import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { createPool, ping } from './db/pool.js';
import { createEventStore } from './events/store.js';
import { createLogger } from './log.js';
import { createAuth } from './portal/auth.js';
import { createQueries } from './portal/queries.js';
import { createReports } from './portal/reports.js';

const log = createLogger('web');

// An unexpected runtime failure leaves process state uncertain. Let the supervisor restart.
process.once('uncaughtException', () => {
  log({ event: 'fatal' });
  process.exit(1);
});

function start() {
  const config = readConfig();
  const dist = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  const built = existsSync(join(dist, 'index.html'));
  if (config.production && !built) throw new Error('BUILD_REQUIRED');

  const pool = config.databaseUrl ? createPool(config.databaseUrl, log, { allowLocal: !config.production }) : null;
  const auth = pool && createAuth({ pool });
  const queries = pool && createQueries({ pool, dataKey: config.city?.dataKey });
  // Client texts are stored encrypted, so there are no reports without the key.
  const reports = pool && config.city ? createReports({ pool, dataKey: config.city.dataKey }) : undefined;
  let stopping = false;
  const app = createApp({
    log,
    production: config.production,
    ingress: pool && config.city
      ? { cityKey: config.city.key, saveEvent: createEventStore({ pool, ...config.city }) }
      : undefined,
    portal: auth && queries ? { auth, queries, reports, origin: config.publicOrigin } : undefined,
    staticDir: built ? dist : undefined,
    async checkReady() {
      if (stopping || !pool) throw new Error('NOT_READY');
      await ping(pool);
    },
  });
  const server = createServer({
    headersTimeout: 10000,
    requestTimeout: 15000,
    keepAliveTimeout: 5000,
    maxHeaderSize: 16384,
  }, app);
  server.setTimeout(30000);

  function shutdown() {
    if (stopping) return;
    stopping = true;
    log({ event: 'stopping' });
    const deadline = setTimeout(() => {
      log({ event: 'shutdown_failed' });
      process.exit(1);
    }, 10000);
    deadline.unref();
    server.close(async (error) => {
      try {
        await pool?.end();
        if (error) throw error;
        log({ event: 'stopped' });
      } catch {
        log({ event: 'shutdown_failed' });
        process.exitCode = 1;
      } finally {
        clearTimeout(deadline);
      }
    });
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  server.on('error', () => {
    log({ event: 'startup_failed' });
    process.exitCode = 1;
    shutdown();
  });
  // The portal can wait for these. Events cannot.
  void Promise.all([queries?.ensureBanks(), config.admin && auth?.ensureAdmin(config.admin)]).catch(() => log({ event: 'pool_error' }));
  server.listen(config.port, config.host, () => log({ event: 'listening' }));
}

try {
  start();
} catch {
  log({ event: 'startup_failed' });
  process.exitCode = 1;
}
