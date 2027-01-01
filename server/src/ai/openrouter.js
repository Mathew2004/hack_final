/** The only place that talks to a model. It sees aliased text and no tools (V3 §6). */

const URL = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * @typedef {{ task: string, model: string, ok: boolean, tokensIn: number, tokensOut: number, cost: string, ms: number }} Usage
 * @typedef {(request: { task: string, model: string, system: string, user: string, schema: object, timeoutMs: number }) =>
 *   Promise<{ data: unknown, usage: Usage }>} AskModel `data` is null when the call failed
 */

/** @param {{ key: string, fetch?: typeof fetch }} options @returns {AskModel} */
export function createModelClient({ key, fetch: send = fetch }) {
  return async ({ task, model, system, user, schema, timeoutMs }) => {
    const started = performance.now();
    /** @type {any} */
    let body = null;
    /** @type {unknown} */
    let data = null;
    try {
      const response = await send(URL, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model, max_tokens: 1000,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          provider: { zdr: true, data_collection: 'deny', require_parameters: true },
          reasoning: model.includes('gemini') ? { effort: 'low' } : { enabled: false },
          response_format: { type: 'json_schema', json_schema: { name: task, strict: true, schema } },
        }),
      });
      body = await response.json();
      if (response.ok) data = JSON.parse(body.choices[0].message.content);
    } catch {
      // A timeout, an outage or a broken answer. The caller falls back, and the cost is still saved.
    }
    return {
      data,
      usage: {
        task, model, ok: data !== null, ms: Math.round(performance.now() - started),
        tokensIn: Number(body?.usage?.prompt_tokens ?? 0), tokensOut: Number(body?.usage?.completion_tokens ?? 0),
        cost: Number(body?.usage?.cost ?? 0).toFixed(8),
      },
    };
  };
}
