// Runs the real web and worker processes against a throwaway PostgreSQL server.
// The app is copied to a temporary folder, so it can never read the root .env or reach a shared database.
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PG_FOLDERS = [
  ...(process.env.PG_BIN ? [process.env.PG_BIN] : []),
  ...[18, 17, 16].flatMap((v) => [
    `/opt/homebrew/opt/postgresql@${v}/bin`, `/usr/local/opt/postgresql@${v}/bin`, `/usr/lib/postgresql/${v}/bin`,
  ]),
  '/usr/bin',
];

/** @returns {Promise<number>} */
export const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    server.close(() => resolve(port));
  });
});

/** @param {string} dir */
export async function startPostgres(dir) {
  const bin = PG_FOLDERS.find((folder) => existsSync(join(folder, 'initdb')));
  if (!bin) throw new Error('PostgreSQL is not installed. Set PG_BIN to the folder that holds initdb.');
  const data = join(dir, 'pg');
  const port = await freePort();
  const password = randomBytes(12).toString('hex');
  await run(join(bin, 'initdb'), ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C']);
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout', join(data, 'server.key'), '-out', join(data, 'server.crt')]);
  const server = spawn(join(bin, 'postgres'), ['-D', data, '-p', String(port), '-h', '127.0.0.1',
    '-c', 'ssl=on', '-c', 'unix_socket_directories=', '-c', 'fsync=off', '-c', 'log_min_messages=fatal'], { stdio: 'ignore' });
  /** @param {string} sql @param {string} database */
  const psql = (sql, database) =>
    run(join(bin, 'psql'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  for (let tries = 0; ; tries += 1) {
    try { await psql('select 1', 'postgres'); break; } catch (error) { if (tries > 50) throw error; await sleep(100); }
  }
  // The same two roles as ops/postgres/init.sh, so missing grants show up here and not in production.
  await psql(`CREATE ROLE golden_owner LOGIN PASSWORD '${password}'`, 'postgres');
  await psql(`CREATE ROLE golden_app LOGIN PASSWORD '${password}'`, 'postgres');
  await psql('CREATE DATABASE golden_hour OWNER golden_owner', 'postgres');
  await psql(`ALTER SCHEMA public OWNER TO golden_owner; GRANT USAGE ON SCHEMA public TO golden_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE golden_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO golden_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE golden_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO golden_app;`, 'golden_hour');
  /** @param {string} role */
  const url = (role) => `postgresql://${role}:${password}@localhost:${port}/golden_hour?sslmode=verify-full&sslrootcert=ops/postgres/ca.crt`;
  /** Rows as text, one per line. @param {string} sql */
  const ask = async (sql) => (await run(join(bin, 'psql'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'golden_hour', '-At', '-c', sql])).stdout.trim();
  const dump = async () => (await run(join(bin, 'pg_dump'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '--data-only', 'golden_hour'], { maxBuffer: 2 ** 28 })).stdout;
  return { url, ask, dump, superuser: `postgresql://postgres@127.0.0.1:${port}/postgres`, certificate: join(data, 'server.crt'), stop: () => stopProcess(server, 'SIGINT') };
}

/** @param {import('node:child_process').ChildProcess} child @param {NodeJS.Signals} signal */
async function stopProcess(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill(signal);
  const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
  await gone;
  clearTimeout(timer);
}

/**
 * @param {{ cityUrl: string, cityKey: string, instance?: string, llm?: 'off' | 'pass' | 'slow' | 'garbage', env?: Record<string, string> }} options
 */
export async function startSandbox({ cityUrl, cityKey, instance = 'fake-1', llm = 'off', env: extra = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-city-'));
  const app = join(dir, 'app');
  /** @type {Awaited<ReturnType<typeof startPostgres>> | undefined} */
  let postgres;
  /** @type {Map<string, import('node:child_process').ChildProcess>} */
  const children = new Map();
  const files = { web: join(dir, 'web.log'), worker: join(dir, 'worker.log'), llm: join(dir, 'llm.jsonl') };

  async function stop() {
    await Promise.all([...children.values()].map((child) => stopProcess(child, 'SIGTERM')));
    await postgres?.stop();
    rmSync(dir, { recursive: true, force: true });
  }

  try {
    postgres = await startPostgres(dir);
    mkdirSync(join(app, 'ops/postgres'), { recursive: true });
    cpSync(join(ROOT, 'server'), join(app, 'server'), { recursive: true, filter: (path) => !/node_modules|fake-city/.test(path) });
    cpSync(join(ROOT, 'package.json'), join(app, 'package.json'));
    cpSync(postgres.certificate, join(app, 'ops/postgres/ca.crt'));
    symlinkSync(join(ROOT, 'node_modules'), join(app, 'node_modules'));
    if (existsSync(join(ROOT, 'web/dist'))) cpSync(join(ROOT, 'web/dist'), join(app, 'web/dist'), { recursive: true });

    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const env = {
      PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), PUBLIC_ORIGIN: url,
      DATABASE_URL: postgres.url('golden_app'),
      CITY_URL: cityUrl, CITY_KEY: cityKey, CITY_INSTANCE: instance, DATA_KEY: randomBytes(32).toString('base64'),
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY ?? 'sk-fake-city',
      NODE_OPTIONS: `--import=${new URL('./llm-guard.js', import.meta.url).href}`,
      LLM_GUARD_MODE: llm, LLM_GUARD_FILE: files.llm, LLM_GUARD_ALLOW: cityUrl,
      ...extra,
    };
    await run(process.execPath, [join(app, 'server/src/migrate.js')], {
      cwd: app, env: { ...env, MIGRATION_DATABASE_URL: postgres.url('golden_owner') },
    });

    /** @param {'web' | 'worker'} name @param {Record<string, string>} [more] Settings that change from now on */
    const start = async (name, more = {}) => {
      Object.assign(env, more);
      const out = openSync(files[name], 'a');
      const child = spawn(process.execPath, [join(app, `server/src/${name}.js`)], { cwd: app, env, stdio: ['ignore', out, out] });
      closeSync(out);
      children.set(name, child);
      for (let tries = 0; tries < 100; tries += 1) {
        if (child.exitCode !== null) throw new Error(`${name} stopped at start:\n${readFileSync(files[name], 'utf8').slice(-1000)}`);
        if (name === 'web' && await fetch(`${url}/health/ready`).then((r) => r.ok, () => false)) return;
        if (name === 'worker' && readFileSync(files.worker, 'utf8').includes('worker_started')) return;
        await sleep(100);
      }
      throw new Error(`${name} did not become ready`);
    };
    /** @param {'web' | 'worker'} name @param {NodeJS.Signals} [signal] */
    const kill = async (name, signal = 'SIGKILL') => {
      const child = children.get(name);
      if (child) await stopProcess(child, signal);
    };
    await start('web');
    await start('worker');
    /** @param {string} file */
    const read = (file) => existsSync(file) ? readFileSync(file, 'utf8') : '';
    return {
      url, start, kill, stop, ask: postgres.ask, dump: postgres.dump,
      logs: () => read(files.web) + read(files.worker),
      /** @returns {{ host: string, blocked?: boolean, body?: any }[]} */
      llmCalls: () => read(files.llm).split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
/** @typedef {Awaited<ReturnType<typeof startSandbox>>} Sandbox */
