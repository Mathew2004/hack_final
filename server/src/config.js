import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { z } from 'zod';

const settings = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.ipv4().default('127.0.0.1'),
  PORT: z.string().regex(/^\d+$/).default('3000').transform(Number).pipe(z.int().min(1).max(65535)),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  // Where browsers open the portal. Writes from any other origin are refused.
  PUBLIC_ORIGIN: z.url({ protocol: /^https?$/ }).transform((url) => new URL(url).origin).optional(),
  // The first admin. Created at the start of the web process, never with a default password.
  ADMIN_EMAIL: z.email().transform((email) => email.toLowerCase()).optional(),
  ADMIN_PASSWORD: z.string().min(12).optional(),
});

const citySettings = z.object({
  CITY_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
  CITY_KEY: z.string().min(1),
  // Change this whenever a new runner container or the Evaluator takes over (V3 §3).
  CITY_INSTANCE: z.string().regex(/^[a-z0-9-]{1,40}$/),
  DATA_KEY: z.base64().transform((key) => Buffer.from(key, 'base64')).refine((key) => key.length === 32),
});

/** Only entry points read the local file. Never export the full environment. */
export const readConfig = () => parseConfig(readEnv());

/** Only the worker may ask for it. Without it, messages are read with local phrases. */
export const readModelKey = () => readEnv().OPENROUTER_API_KEY || null;

/** The owner role. Only the migration command may ask for it. */
export function readMigrationUrl() {
  const url = readEnv().MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_REQUIRED');
  return url;
}

/** @returns {NodeJS.ProcessEnv} */
function readEnv() {
  /** @type {NodeJS.ProcessEnv} */
  let local = {};
  if (process.env.NODE_ENV !== 'production') {
    try {
      local = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8'));
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    }
  }
  return { ...local, ...process.env };
}

/** @param {NodeJS.ProcessEnv} env */
export function parseConfig(env) {
  // An empty line in an env file means that the setting is not set.
  const parsed = settings.safeParse(Object.fromEntries(Object.entries(env).filter(([, value]) => value !== '')));
  if (!parsed.success) throw new Error('INVALID_CONFIG');
  const { NODE_ENV, HOST, PORT, DATABASE_URL, PUBLIC_ORIGIN, ADMIN_EMAIL, ADMIN_PASSWORD } = parsed.data;
  if (NODE_ENV === 'production' && !DATABASE_URL) throw new Error('DATABASE_REQUIRED');

  // All four, or none while the service is not connected to a City yet.
  const names = /** @type {const} */ (['CITY_URL', 'CITY_KEY', 'CITY_INSTANCE', 'DATA_KEY']);
  const city = names.some((name) => env[name]) ? citySettings.safeParse(env) : null;
  if (city && !city.success) throw new Error('INVALID_CITY_CONFIG');
  if (NODE_ENV === 'production' && !city) throw new Error('CITY_REQUIRED');

  return Object.freeze({
    production: NODE_ENV === 'production',
    host: HOST,
    port: PORT,
    databaseUrl: DATABASE_URL,
    publicOrigin: PUBLIC_ORIGIN,
    admin: ADMIN_EMAIL && ADMIN_PASSWORD ? { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } : undefined,
    city: city?.data && {
      url: city.data.CITY_URL,
      key: city.data.CITY_KEY,
      instance: city.data.CITY_INSTANCE,
      dataKey: city.data.DATA_KEY,
    },
  });
}
