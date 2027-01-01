import { argon2, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { orm } from '../db/drizzle.js';
import { banks, sessions, users } from '../db/schema.js';

const HOURS = 12;
export const COOKIE = 'gh_session';
/** OWASP's Argon2id profile: 19 MiB, two passes. */
const COST = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const derive = promisify(argon2);

/** @typedef {{ id: number, email: string, role: 'ADMIN' | 'OFFICER' | 'CLIENT', bank: string | null }} Viewer */

/** @param {string} password */
export async function hashPassword(password) {
  const nonce = randomBytes(16);
  const tag = await derive('argon2id', { message: password, nonce, ...COST });
  return `argon2id$${nonce.toString('base64url')}$${Buffer.from(tag).toString('base64url')}`;
}

/** @param {string} password @param {string} stored */
async function samePassword(password, stored) {
  const [, nonce, tag] = stored.split('$');
  const expected = Buffer.from(tag, 'base64url');
  const actual = Buffer.from(await derive('argon2id', { message: password, nonce: Buffer.from(nonce, 'base64url'), ...COST }));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** @param {string} token */
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

/** Sign-in and sessions. Every rule is checked here on the server, for every request (V3 §10). @param {{ pool: import('pg').Pool }} deps */
export function createAuth({ pool }) {
  const db = orm(pool);
  // Compared when the address is unknown, so both answers take the same time.
  const nobody = hashPassword(randomBytes(16).toString('hex'));

  /** An officer needs their own approval and their bank's. Suspending either works at once. A bank's state never shuts out a client. */
  const mayEnter = sql`${users.status} = 'APPROVED' and (${users.role} in ('ADMIN', 'CLIENT') or ${banks.status} = 'APPROVED')`;

  return {
    /** Create the first admin from the environment, or set its password again. @param {{ email: string, password: string }} admin */
    async ensureAdmin({ email, password }) {
      const [saved] = await db.select().from(users).where(eq(users.email, email));
      if (saved && await samePassword(password, saved.passwordHash)) return;
      const values = { passwordHash: await hashPassword(password), role: /** @type {const} */ ('ADMIN'), status: /** @type {const} */ ('APPROVED'), bank: null };
      await db.insert(users).values({ email, ...values }).onConflictDoUpdate({ target: users.email, set: values });
    },

    /** A new officer always waits for the admin, even at a bank that is already approved. @param {{ email: string, password: string, bank: string }} form */
    async signUp({ email, password, bank }) {
      const passwordHash = await hashPassword(password);
      await db.transaction(async (tx) => {
        await tx.insert(users).values({ email, passwordHash, role: 'OFFICER', bank }).onConflictDoNothing();
        await tx.update(banks).set({ status: 'PENDING' }).where(and(eq(banks.id, bank), eq(banks.status, 'NEW')));
      });
    },

    /** A client needs no approval, because they reach their own reports only. @param {{ name: string, email: string, password: string, bank: string }} form */
    async signUpClient({ name, email, password, bank }) {
      await db.insert(users).values({ name, email, passwordHash: await hashPassword(password), role: 'CLIENT', bank, status: 'APPROVED' }).onConflictDoNothing();
    },

    /**
     * @param {string} email @param {string} password
     * @returns {Promise<{ token: string } | 'WRONG' | 'WAITING'>} `WAITING` only after the right password
     */
    async signIn(email, password) {
      const [user] = await db.select({ id: users.id, hash: users.passwordHash, ok: mayEnter }).from(users).leftJoin(banks, eq(banks.id, users.bank)).where(eq(users.email, email));
      if (!await samePassword(password, user?.hash ?? await nobody) || !user) return 'WRONG';
      if (!user.ok) return 'WAITING';
      const token = randomBytes(32).toString('base64url');
      await db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
      await db.insert(sessions).values({ tokenHash: hashToken(token), userId: user.id, expiresAt: sql`now() + make_interval(hours => ${HOURS})` });
      return { token };
    },

    /** Who sends this request? Checked against the database every time. @param {string | undefined} token @returns {Promise<Viewer | null>} */
    async viewer(token) {
      if (!token) return null;
      const [user] = await db.select({ id: users.id, email: users.email, role: users.role, bank: users.bank }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId)).leftJoin(banks, eq(banks.id, users.bank))
        .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, sql`now()`), mayEnter));
      return user ?? null;
    },

    /** @param {string | undefined} token */
    async signOut(token) {
      if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    },
  };
}
/** @typedef {ReturnType<typeof createAuth>} Auth */
