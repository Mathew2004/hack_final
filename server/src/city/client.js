import { z } from 'zod';
import { envelope } from './events.js';
import { createLimiter } from './limiter.js';

/** `code` is the City's fixed error code, or our own when there was no usable answer. */
export class CityError extends Error {
  /** @param {string} code @param {number | null} [status] */
  constructor(code, status = null) {
    super(code);
    this.name = 'CityError';
    this.code = code;
    this.status = status;
  }
}

const errorBody = z.object({ error: z.string().regex(/^[A-Z][A-Z_]{0,39}$/) });
const connected = z.object({ bank: z.string(), connected: z.literal(true) });
const inbox = z.object({ events: z.array(envelope) });

/**
 * @param {{ url: string, key: string, fetch?: typeof fetch, timeoutMs?: number }} options
 */
export function createCityClient({ url, key, fetch: send = fetch, timeoutMs = 5000 }) {
  /** @type {Map<string, ReturnType<typeof createLimiter>>} */
  const limiters = new Map();

  /**
   * @template T
   * @param {{ run: string, path: string, answer: import('zod').ZodType<T>, body?: unknown, priority?: number }} request
   * @returns {Promise<T>}
   */
  async function call({ run, path, answer, body, priority = 50 }) {
    let limiter = limiters.get(run);
    if (!limiter) limiters.set(run, limiter = createLimiter());
    await limiter(priority);

    let response;
    let content;
    try {
      response = await send(`${url}/v1/runs/${encodeURIComponent(run)}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      content = await response.text();
    } catch {
      // The request may have arrived. Callers must treat the outcome as unknown.
      throw new CityError('NO_ANSWER');
    }

    let json;
    try {
      json = JSON.parse(content);
    } catch {
      throw new CityError('BAD_ANSWER', response.status);
    }
    if (!response.ok) {
      throw new CityError(errorBody.safeParse(json).data?.error ?? 'BAD_ANSWER', response.status);
    }
    const parsed = answer.safeParse(json);
    if (!parsed.success) throw new CityError('BAD_ANSWER', response.status);
    return parsed.data;
  }

  return {
    /** @param {string} run @param {string} bank @param {string} token */
    connectBank: (run, bank, token) => call({
      run, path: `/banks/${encodeURIComponent(bank)}/connect`, body: { token }, answer: connected, priority: 0,
    }),
    /** Every event after number `after`, in order. @param {string} run @param {number} after */
    readInbox: async (run, after) =>
      (await call({ run, path: `/inbox?after=${after}`, answer: inbox, priority: 20 })).events,
  };
}
/** @typedef {ReturnType<typeof createCityClient>} CityClient */
