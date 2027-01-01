import express from 'express';
import { z } from 'zod';
import { sendError } from '../http/errors.js';
import { COOKIE } from './auth.js';

const MAX_TRIES = 10;
const WINDOW_MS = 15 * 60 * 1000;

const email = z.email().max(200).transform((value) => value.toLowerCase());
const login = z.strictObject({ email, password: z.string().min(1).max(200) });
const signup = z.strictObject({ email, password: z.string().min(12).max(200), bank: z.enum(['BCB', 'DOEL', 'NEON', 'OHB', 'SKY']) });
const notice = z.strictObject({ body: z.string().trim().min(3).max(1000) });
const status = z.strictObject({ status: z.enum(['APPROVED', 'SUSPENDED']) });
const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Slow down guessing. One process serves sign-in, so memory is enough. */
function createThrottle() {
  /** @type {Map<string, { count: number, until: number }>} */
  const seen = new Map();
  return (/** @type {string} */ key) => {
    const now = Date.now();
    for (const [name, item] of seen) if (item.until < now) seen.delete(name);
    const item = seen.get(key) ?? { count: 0, until: now + WINDOW_MS };
    item.count += 1;
    seen.set(key, item);
    return item.count <= MAX_TRIES;
  };
}

/**
 * The portal's API. Deny by default: each route names who may use it.
 * @param {{ auth: import('./auth.js').Auth, queries: import('./queries.js').Queries, origin?: string, production: boolean }} deps
 */
export function portalRoutes({ auth, queries, origin, production }) {
  const router = express.Router();
  const allowed = createThrottle();
  const cookie = /** @type {const} */ ({ httpOnly: true, secure: production, sameSite: 'strict', path: '/' });

  router.use((req, res, next) => {
    if (req.method === 'GET') return next();
    // A browser always names its origin on a write. Anything else is not our page.
    const expected = origin ?? `${req.protocol}://${req.get('host')}`;
    if (req.get('origin') !== expected && !(!production && req.get('origin')?.startsWith('http://127.0.0.1:')) && !(!production && req.get('origin')?.startsWith('http://localhost:'))) {
      return sendError(res, 'FORBIDDEN');
    }
    if (!req.is('application/json')) return sendError(res, 'INVALID_REQUEST');
    next();
  }, express.json({ limit: '20kb' }));

  /** @param {import('express').Request} req */
  const token = (req) => req.headers.cookie?.split(/;\s*/u).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

  /**
   * @param {string} label for the access log @param {'ANY' | 'ADMIN' | 'OFFICER'} role
   * @param {(viewer: import('./auth.js').Viewer, req: import('express').Request) => Promise<unknown>} work nothing found gives 404
   * @returns {import('express').RequestHandler}
   */
  const guarded = (label, role, work) => async (req, res) => {
    res.locals.route = label;
    const viewer = await auth.viewer(token(req));
    if (!viewer) return sendError(res, 'UNAUTHORIZED');
    if (role !== 'ANY' && viewer.role !== role) return sendError(res, 'FORBIDDEN');
    const result = await work(viewer, req);
    if (result === null || result === undefined) return sendError(res, 'NOT_FOUND');
    res.json(result);
  };
  /** @template T @param {import('zod').ZodType<T>} schema @param {unknown} value */
  const parse = (schema, value) => {
    const result = schema.safeParse(value);
    if (!result.success) throw Object.assign(new Error('INVALID_REQUEST'), { code: 'INVALID_REQUEST' });
    return result.data;
  };

  router.get('/banks', async (_req, res) => {
    res.locals.route = 'signup';
    res.json(await queries.bankNames());
  });
  router.post('/signup', async (req, res) => {
    res.locals.route = 'signup';
    if (!allowed(`signup|${req.ip}`)) return sendError(res, 'SLOW_DOWN');
    await auth.signUp(parse(signup, req.body));
    // The same answer for a known address, so nobody can test who has an account.
    res.status(202).json({ status: 'WAITING' });
  });
  router.post('/login', async (req, res) => {
    res.locals.route = 'session';
    const form = parse(login, req.body);
    if (!allowed(`login|${req.ip}`) || !allowed(`login|${form.email}`)) return sendError(res, 'SLOW_DOWN');
    const result = await auth.signIn(form.email, form.password);
    if (result === 'WRONG') return sendError(res, 'WRONG_LOGIN');
    if (result === 'WAITING') return sendError(res, 'NOT_APPROVED');
    await auth.signOut(token(req));
    res.cookie(COOKIE, result.token, { ...cookie, maxAge: 12 * 3600 * 1000 }).json({ status: 'OK' });
  });
  router.post('/logout', async (req, res) => {
    res.locals.route = 'session';
    await auth.signOut(token(req));
    res.clearCookie(COOKIE, cookie).json({ status: 'OK' });
  });
  router.get('/me', guarded('session', 'ANY', async ({ email: address, role, bank }) => ({ email: address, role, bank })));

  router.get('/cases', guarded('cases', 'ANY', (viewer, req) => queries.cases(viewer, { unsure: req.query.unsure === '1', open: req.query.open === '1' })));
  router.get('/cases/:id', guarded('cases', 'ANY', (viewer, req) => queries.case(viewer, parse(id, req.params.id))));
  router.get('/freezes', guarded('bank', 'ANY', (viewer) => queries.freezes(viewer)));
  router.get('/documents', guarded('bank', 'ANY', (viewer) => queries.documents(viewer)));
  router.get('/activity', guarded('bank', 'ANY', (viewer) => queries.activity(viewer)));

  router.get('/notices', guarded('bank', 'OFFICER', (viewer) => queries.notices(String(viewer.bank))));
  router.post('/notices', guarded('bank', 'OFFICER', (viewer, req) => queries.addNotice(String(viewer.bank), parse(notice, req.body).body)));
  router.put('/notices/:id', guarded('bank', 'OFFICER', (viewer, req) => queries.changeNotice(String(viewer.bank), parse(id, req.params.id), parse(notice, req.body).body)));
  router.delete('/notices/:id', guarded('bank', 'OFFICER', (viewer, req) => queries.removeNotice(String(viewer.bank), parse(id, req.params.id))));

  router.get('/admin/overview', guarded('admin', 'ADMIN', () => queries.overview()));
  router.get('/admin/people', guarded('admin', 'ADMIN', () => queries.people()));
  router.put('/admin/banks/:bank', guarded('admin', 'ADMIN', (_viewer, req) => queries.setBank(String(req.params.bank), parse(status, req.body).status)));
  router.put('/admin/officers/:id', guarded('admin', 'ADMIN', (_viewer, req) => queries.setOfficer(parse(id, req.params.id), parse(status, req.body).status)));

  router.use((_req, res) => sendError(res, 'NOT_FOUND'));
  return router;
}
