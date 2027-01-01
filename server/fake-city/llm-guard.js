// Loaded into the app's processes with --import. Records every model request and blocks unexpected hosts.
import { appendFileSync } from 'node:fs';

const send = globalThis.fetch;
const mode = process.env.LLM_GUARD_MODE;
const file = process.env.LLM_GUARD_FILE;
const allowed = new URL(process.env.LLM_GUARD_ALLOW ?? 'http://127.0.0.1').origin;

/** @param {object} entry */
const record = (entry) => { if (file) appendFileSync(file, JSON.stringify(entry) + '\n'); };

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const { origin, host } = new URL(request.url);
  if (origin === allowed) return send(input, init);
  if (host !== 'openrouter.ai') {
    record({ host, blocked: true });
    throw new TypeError('fetch failed');
  }
  const text = await request.clone().text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  record({ host, body });
  if (mode === 'pass') return send(input, init);
  if (mode === 'garbage') {
    return Response.json({ choices: [{ message: { content: '{"kind":"FREEZE_NOW","lost":"[AMOUNT_999]"' } }], usage: { cost: 0 } });
  }
  if (mode === 'slow') {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 30_000);
      request.signal.addEventListener('abort', () => { clearTimeout(timer); reject(request.signal.reason); });
    });
  }
  return Response.json({ error: { message: 'unavailable', code: 503 } }, { status: 503 });
};
