import express from 'express';
import { envelope } from '../city/events.js';
import { sameSecret } from '../crypto.js';
import { sendError } from '../http/errors.js';

/**
 * Answer 200 only after the event is committed. No City, model or file work here.
 * @param {{ cityKey: string, saveEvent: import('./store.js').SaveEvent, log: import('../log.js').Log }} deps
 * @returns {import('express').RequestHandler[]}
 */
export function eventIngress({ cityKey, saveEvent, log }) {
  return [
    (req, res, next) => {
      res.locals.route = 'events';
      if (sameSecret(req.get('authorization') ?? '', `Bearer ${cityKey}`)) next();
      else sendError(res, 'UNAUTHORIZED');
    },
    express.json({ limit: '1mb' }),
    async (req, res) => {
      const event = envelope.safeParse(req.body);
      if (!event.success) return sendError(res, 'INVALID_EVENT');
      if (event.data.kind !== 'CONNECTION_CHECK') {
        try {
          if (await saveEvent(event.data) === 'conflict') log({ event: 'event_conflict' });
        } catch {
          // Without a 200 the City sends the event again.
          return sendError(res, 'SERVICE_UNAVAILABLE');
        }
      }
      res.json({ ok: true });
    },
  ];
}
