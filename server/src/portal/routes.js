import express from 'express';
import { z } from 'zod';
import { sendError } from '../http/errors.js';
import { COOKIE } from './auth.js';

const MAX_TRIES = 10;
const WINDOW_MS = 15 * 60 * 1000;

const email = z.email().max(200).transform((value) => value.toLowerCase());
const login = z.strictObject({ email, password: z.string().min(1).max(200) });
const signup = z.strictObject({ email, password: z.string().min(12).max(200), bank: z.enum(['BCB', 'DOEL', 'NEON', 'OHB', 'SKY']) });
const clientSignup = signup.extend({ name: z.string().trim().min(2).max(100) });
const reportText = { text: z.string().trim().min(3).max(4000), key: z.uuid() };
const report = z.strictObject({ title: z.string().trim().min(3).max(120), ...reportText });
const reportMessage = z.strictObject(reportText);
const notice = z.strictObject({ body: z.string().trim().min(3).max(1000) });
const status = z.strictObject({ status: z.enum(['APPROVED', 'SUSPENDED']) });
const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Who may use a route. A client has a bank too, so every route that is scoped by bank must leave clients out. */
const ROLES = /** @type {const} */ ({ ANY: ['ADMIN', 'OFFICER', 'CLIENT'], STAFF: ['ADMIN', 'OFFICER'], ADMIN: ['ADMIN'], OFFICER: ['OFFICER'], CLIENT: ['CLIENT'] });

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
 * @param {{ auth: import('./auth.js').Auth, queries: import('./queries.js').Queries, reports?: import('./reports.js').Reports, origin?: string, production: boolean }} deps
 */
export function portalRoutes({ auth, queries, reports, origin, production }) {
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
   * @param {string} label for the access log @param {keyof typeof ROLES} role
   * @param {(viewer: import('./auth.js').Viewer, req: import('express').Request) => Promise<unknown>} work nothing found gives 404
   * @returns {import('express').RequestHandler}
   */
  const guarded = (label, role, work) => async (req, res) => {
    res.locals.route = label;
    const viewer = await auth.viewer(token(req));
    if (!viewer) return sendError(res, 'UNAUTHORIZED');
    if (!(/** @type {readonly string[]} */ (ROLES[role])).includes(viewer.role)) return sendError(res, 'FORBIDDEN');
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
  router.post('/client/signup', async (req, res) => {
    res.locals.route = 'signup';
    if (!allowed(`signup|${req.ip}`)) return sendError(res, 'SLOW_DOWN');
    await auth.signUpClient(parse(clientSignup, req.body));
    // A known address gets the same answer here too. Its password does not change.
    res.status(202).json({ status: 'OK' });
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

  router.get('/cases', guarded('cases', 'STAFF', (viewer, req) => queries.cases(viewer, { unsure: req.query.unsure === '1', open: req.query.open === '1' })));
  router.get('/cases/:id', guarded('cases', 'STAFF', (viewer, req) => queries.case(viewer, parse(id, req.params.id))));
  router.get('/freezes', guarded('bank', 'STAFF', (viewer) => queries.freezes(viewer)));
  router.get('/documents', guarded('bank', 'STAFF', (viewer) => queries.documents(viewer)));
  router.get('/activity', guarded('bank', 'STAFF', (viewer) => queries.activity(viewer)));

  router.get('/notices', guarded('bank', 'OFFICER', (viewer) => queries.notices(String(viewer.bank))));
  router.post('/notices', guarded('bank', 'OFFICER', (viewer, req) => queries.addNotice(String(viewer.bank), parse(notice, req.body).body)));
  router.put('/notices/:id', guarded('bank', 'OFFICER', (viewer, req) => queries.changeNotice(String(viewer.bank), parse(id, req.params.id), parse(notice, req.body).body)));
  router.delete('/notices/:id', guarded('bank', 'OFFICER', (viewer, req) => queries.removeNotice(String(viewer.bank), parse(id, req.params.id))));

  if (reports) {
    /** Each message can cost a model call. @param {import('./auth.js').Viewer} viewer */
    const slow = (viewer) => {
      if (!allowed(`report|${viewer.id}`)) throw Object.assign(new Error('SLOW_DOWN'), { code: 'SLOW_DOWN' });
    };
    router.get('/reports', guarded('reports', 'ANY', (viewer) => reports.list(viewer)));
    router.get('/reports/:id', guarded('reports', 'ANY', (viewer, req) => reports.one(viewer, parse(id, req.params.id))));
    router.post('/reports', guarded('reports', 'CLIENT', (viewer, req) => {
      const form = parse(report, req.body);
      slow(viewer);
      return reports.open(viewer, form);
    }));
    router.post('/reports/:id/messages', guarded('reports', 'CLIENT', (viewer, req) => {
      const form = parse(reportMessage, req.body);
      slow(viewer);
      return reports.add(viewer, parse(id, req.params.id), form);
    }));
  }

  router.get('/admin/overview', guarded('admin', 'ADMIN', () => queries.overview()));
  router.get('/admin/people', guarded('admin', 'ADMIN', () => queries.people()));
  router.put('/admin/banks/:bank', guarded('admin', 'ADMIN', (_viewer, req) => queries.setBank(String(req.params.bank), parse(status, req.body).status)));
  router.put('/admin/officers/:id', guarded('admin', 'ADMIN', (_viewer, req) => queries.setOfficer(parse(id, req.params.id), parse(status, req.body).status)));

  router.put('/admin/clients/:id', guarded('admin', 'ADMIN', (_viewer, req) => queries.setClient(parse(id, req.params.id), parse(status, req.body).status)));

  router.use((_req, res) => sendError(res, 'NOT_FOUND'));
  return router;
}
