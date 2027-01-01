// Plays the fake City inside a Linux container, for computers without PostgreSQL such as Windows.
// Usage: node --env-file=.env server/fake-city/docker.js easy --speed 3
// It takes the same arguments as run.js, except --target and --json.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
/** @param {string[]} args */
const docker = (args) => spawnSync('docker', args, { cwd: root, stdio: 'inherit' }).status ?? 1;

const built = docker(['build', '-q', '-t', 'fake-city', '-f', 'server/fake-city/Dockerfile', '.']);
// Only the model key goes in, by name. The rest of .env stays outside, and the code is read-only.
process.exitCode = built || docker(['run', '--rm', '-e', 'OPENROUTER_API_KEY', '-v', `${root}:/code:ro`, 'fake-city', ...process.argv.slice(2)]);
