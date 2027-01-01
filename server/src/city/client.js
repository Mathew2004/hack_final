import { z } from 'zod';
import { envelope } from './events.js';
import { createLimiter } from './limiter.js';
import * as shapes from './records.js';

/** `code` is the City's fixed error code, or our own when there was no usable answer. */
export class CityError extends Error {
  /** @param {string} code @param {number | null} [status] @param {string} [caseId] the case that already has a message */
  constructor(code, status = null, caseId = undefined) {
    super(code);
    this.name = 'CityError';
    this.code = code;
    this.status = status;
    this.caseId = caseId;
  }
}

/** The request did not happen, so the same one can go again. */
export const DID_NOT_HAPPEN = Object.freeze(['BANK_UNAVAILABLE', 'SLOW_DOWN']);
/** The request may have worked. Only the City can tell (V3 §5). */
export const MAY_HAVE_WORKED = Object.freeze(['NO_ANSWER', 'BANK_TIMEOUT', 'BAD_ANSWER', 'CITY_ERROR']);

const errorBody = z.object({ error: z.string().regex(/^[A-Z][A-Z_]{0,39}$/), case_id: z.string().optional() });
const connected = z.object({ bank: z.string(), connected: z.literal(true) });
const inbox = z.object({ events: z.array(envelope) });
const anything = z.looseObject({});
const SLOW_RETRIES = 4;
const SLOW_MS = 250;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * @param {{ url: string, key: string, fetch?: typeof fetch, timeoutMs?: number }} options
 */
export function createCityClient({ url, key, fetch: send = fetch, timeoutMs = 5000 }) {
  /** @type {Map<string, ReturnType<typeof createLimiter>>} */
  const limiters = new Map();

  /** Every request waits here, because the City counts them all. @param {string | null} run @param {number} priority */
  function turn(run, priority) {
    const name = run ?? 'library';
    let limiter = limiters.get(name);
    if (!limiter) limiters.set(name, limiter = createLimiter());
    return limiter(priority);
  }

  /**
   * @template T
   * @param {{ run: string | null, path: string, answer: import('zod').ZodType<T>, body?: unknown, priority?: number, key?: string }} request
   *   without a run, for the document library. `key` is the idempotency key
   * @returns {Promise<T>}
   */
  async function call(request) {
    for (let tries = 0; ; tries += 1) {
      try {
        return await once(request);
      } catch (error) {
        // Too many at once. It did not happen, so the same request simply waits for its next turn.
        if (!(error instanceof CityError) || error.code !== 'SLOW_DOWN' || tries >= SLOW_RETRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, SLOW_MS * (tries + 1)));
      }
    }
  }

  /**
   * @template T
   * @param {{ run: string | null, path: string, answer: import('zod').ZodType<T>, body?: unknown, priority?: number, key?: string }} request
   * @returns {Promise<T>}
   */
  async function once({ run, path, answer, body, priority = 50, key: idempotencyKey }) {
    await turn(run, priority);

    let response;
    let content;
    try {
      response = await send(`${url}/v1${run === null ? '' : `/runs/${encodeURIComponent(run)}`}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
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
      const known = errorBody.safeParse(json).data;
      throw new CityError(known?.error ?? 'BAD_ANSWER', response.status, known?.case_id);
    }
    const parsed = answer.safeParse(json);
    if (!parsed.success) throw new CityError('BAD_ANSWER', response.status);
    return parsed.data;
  }

  /** @param {string} value */
  const safe = encodeURIComponent;

  /** A PDF from the configured City only, with a size limit. @param {string | null} run @param {string} path @returns {Promise<Buffer>} */
  async function download(run, path) {
    await turn(run, 20);
    try {
      const response = await send(`${url}/v1${path}`, {
        headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs * 2),
      });
      if (!response.ok) throw new CityError('BAD_ANSWER', response.status);
      if (Number(response.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) throw new CityError('FILE_TOO_LARGE');
      const body = Buffer.from(await response.arrayBuffer());
      if (body.length > MAX_FILE_BYTES) throw new CityError('FILE_TOO_LARGE');
      return body;
    } catch (error) {
      throw error instanceof CityError ? error : new CityError('NO_ANSWER');
    }
  }

  return {
    /** @param {string} run @param {string} bank @param {string} token */
    connectBank: (run, bank, token) => call({
      run, path: `/banks/${safe(bank)}/connect`, body: { token }, answer: connected, priority: 0,
    }),
    /** Every event after number `after`, in order. @param {string} run @param {number} after */
    readInbox: async (run, after) =>
      (await call({ run, path: `/inbox?after=${after}`, answer: inbox, priority: 20 })).events,

    /** @param {string} run */
    readRun: (run) => call({ run, path: '', answer: shapes.run, priority: 20 }),
    /** @param {string} run @param {string} action */
    readAction: (run, action) => call({ run, path: `/actions/${safe(action)}`, answer: shapes.action, priority: 20 }),
    /** @param {string} run @param {string} freeze */
    readFreeze: (run, freeze) => call({ run, path: `/freezes/${safe(freeze)}`, answer: shapes.freeze, priority: 20 }),
    /** @param {string} run @param {string} ref */
    readTransfer: (run, ref) => call({ run, path: `/transfers/${safe(ref)}`, answer: shapes.transfer, priority: 40 }),
    /** @param {string} run @param {string} account */
    readAccount: (run, account) => call({ run, path: `/accounts/${safe(account)}`, answer: shapes.account, priority: 40 }),
    /** Newest first, 200 at most. @param {string} run @param {string} account @param {string} [to] only until this time */
    readAccountTransfers: async (run, account, to) => (await call({
      run, path: `/accounts/${safe(account)}/transfers${to ? `?to=${safe(to)}` : ''}`, answer: shapes.accountTransfers, priority: 40,
    })).transfers,

    /** @param {string} run @param {string} message @param {string} text */
    reply: (run, message, text) => call({
      run, path: `/messages/${safe(message)}/reply`, body: { message: text }, answer: anything, priority: 30,
    }),
    /** @param {string} run @param {string[]} messageIds */
    openCase: async (run, messageIds) => (await call({
      run, path: '/cases', body: { message_ids: messageIds }, answer: shapes.caseId, priority: 30,
    })).case_id,
    /** @param {string} run @param {string} caseId @param {string} message */
    addMessage: (run, caseId, message) => call({
      run, path: `/cases/${safe(caseId)}/messages`, body: { message_id: message }, answer: anything, priority: 30,
    }),
    /** @param {string} run @param {string} caseId @param {object} action @param {string} idempotencyKey @param {number} [priority] */
    startAction: (run, caseId, action, idempotencyKey, priority = 10) => call({
      run, path: `/cases/${safe(caseId)}/actions`, body: action, key: idempotencyKey, answer: shapes.started, priority,
    }),
    /**
     * @param {string} run @param {string} caseId
     * @param {{ outcome: string, message_to_caller: string, report_to_bank: string, evidence: string[] }} closing
     */
    closeCase: (run, caseId, closing) => call({
      run, path: `/cases/${safe(caseId)}/close`, body: closing, answer: anything, priority: 30,
    }),

    /** @param {string} run @param {string} fileId */
    readFile: (run, fileId) => download(run, `/runs/${safe(run)}/files/${safe(fileId)}`),
    /** @param {string} documentId */
    readDocumentFile: (documentId) => download(null, `/documents/${safe(documentId)}/file`),

    /** The whole library, in force before any run. */
    async readDocuments() {
      /** @type {import('zod').infer<typeof shapes.document>[]} */
      const all = [];
      for (let offset = 0, total = 1; offset < total;) {
        const page = await call({ run: null, path: `/documents?limit=50&offset=${offset}`, answer: shapes.documents });
        if (!page.documents.length) break;
        all.push(...page.documents);
        offset += page.documents.length;
        total = page.total;
      }
      return all;
    },
  };
}
/** @typedef {ReturnType<typeof createCityClient>} CityClient */
