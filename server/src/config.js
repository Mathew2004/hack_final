import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { z } from 'zod';

const settings = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.ipv4().default('127.0.0.1'),
  PORT: z.string().regex(/^\d+$/).default('3000').transform(Number).pipe(z.int().min(1).max(65535)),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
});

/** Only entry points read the local file. Never export the full environment. */
export function readConfig() {
  let local = {};
  if (process.env.NODE_ENV !== 'production') {
    try {
      local = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8'));
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    }
  }
  return parseConfig({ ...local, ...process.env });
}

/** @param {NodeJS.ProcessEnv} env */
export function parseConfig(env) {
  const parsed = settings.safeParse(env);
  if (!parsed.success) throw new Error('INVALID_CONFIG');
  const { NODE_ENV, HOST, PORT, DATABASE_URL } = parsed.data;
  if (NODE_ENV === 'production' && !DATABASE_URL) throw new Error('DATABASE_REQUIRED');

  return Object.freeze({
    production: NODE_ENV === 'production',
    host: HOST,
    port: PORT,
    databaseUrl: DATABASE_URL,
  });
}
