import { randomUUID } from 'node:crypto';

import { method } from '../log.js';

/**
 * Never derive labels from the URL or trust incoming correlation IDs.
 * @param {import('../log.js').Log} log
 * @returns {import('express').RequestHandler}
 */
export function accessLog(log) {
  return (req, res, next) => {
    const start = performance.now();
    const requestId = randomUUID();
    res.set('X-Request-Id', requestId);
    res.locals.requestId = requestId;
    res.locals.route = 'unmatched';

    // close fires after a complete response and on a disconnected client.
    res.once('close', () => {
      log({
        event: res.writableFinished ? 'http_completed' : 'http_aborted',
        requestId,
        method: method.safeParse(req.method).data ?? 'OTHER',
        route: res.locals.route,
        status: res.writableFinished ? res.statusCode : null,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
      });
    });
    next();
  };
}
