// Runs the service's own tests with a throwaway database. Without one, npm test skips every database test.
import { spawn } from 'node:child_process';
import { globSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPostgres } from './sandbox.js';

const dir = mkdtempSync(join(tmpdir(), 'fake-city-'));
const postgres = await startPostgres(dir);
const child = spawn(process.execPath, ['--test', ...globSync('server/test/*.test.js')], {
  stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: postgres.superuser },
});
process.exitCode = await new Promise((resolve) => child.once('exit', (code) => resolve(code ?? 1)));
await postgres.stop();
rmSync(dir, { recursive: true, force: true });
