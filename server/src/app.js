import express from 'express';
import helmet from 'helmet';
import { join } from 'node:path';
import { accessLog } from './http/access.js';
import { eventIngress } from './events/ingress.js';
import { handleError, sendError } from './http/errors.js';
import { portalRoutes } from './portal/routes.js';

/**
 * No environment, database or listen side effects at import time.
 * @param {{
 *   log: import('./log.js').Log,
 *   checkReady: () => Promise<void>,
 *   ingress?: { cityKey: string, saveEvent: import('./events/store.js').SaveEvent },
 *   portal?: { auth: import('./portal/auth.js').Auth, queries: import('./portal/queries.js').Queries, reports?: import('./portal/reports.js').Reports, origin?: string },
 *   production?: boolean,
 *   staticDir?: string
 * }} options
 */
export function createApp({ log, checkReady, ingress, portal, production = false, staticDir }) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  // nginx on the same host is the only proxy, so its address is the client's for rate limits.
  if (production) app.set('trust proxy', 'loopback, uniquelocal');
  app.enable('case sensitive routing');
  app.enable('strict routing');
  app.use(accessLog(log));
  app.use(helmet({
    strictTransportSecurity: production,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: production ? [] : null,
      },
    },
  }));
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/health/live', (_req, res) => {
    res.locals.route = 'live';
    res.json({ status: 'ok' });
  });

  app.get('/health/ready', async (_req, res) => {
    res.locals.route = 'ready';
    try {
      await checkReady();
      res.json({ status: 'ready' });
    } catch {
      sendError(res, 'SERVICE_UNAVAILABLE');
    }
  });

  if (ingress) app.post('/events', eventIngress({ ...ingress, log }));
  else {
    // Never acknowledge an event we cannot store.
    app.post('/events', (_req, res) => {
      res.locals.route = 'events';
      sendError(res, 'INGRESS_DISABLED');
    });
  }

  if (portal) app.use('/api', portalRoutes({ ...portal, production }));

  if (staticDir) {
    app.use('/assets', (_req, res, next) => {
      res.locals.route = 'asset';
      next();
    }, express.static(join(staticDir, 'assets'), { index: false, redirect: false }));
    app.get('/', (_req, res) => {
      res.locals.route = 'index';
      res.sendFile(join(staticDir, 'index.html'));
    });
  }

  app.use((_req, res) => sendError(res, 'NOT_FOUND'));
  app.use(handleError);
  return app;
}
