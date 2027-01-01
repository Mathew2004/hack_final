// Checks bodies against the City's own published OpenAPI file, so the fake City cannot drift from the real one.
import { readFileSync } from 'node:fs';

/** @typedef {{ error: string, field: string, expected: string }} Problem */
const spec = JSON.parse(readFileSync(new URL('./openapi.json', import.meta.url), 'utf8'));
const schemas = spec.components.schemas;
export const ACTION_SCHEMAS = /** @type {Record<string, string>} */ ({
  WATCH_ACCOUNT: 'WatchAccount', ASK_CALLER: 'AskCaller', REQUEST_FREEZE: 'RequestFreeze', CONFIRM_FREEZE: 'ConfirmFreeze',
  RELEASE_FREEZE: 'ReleaseFreeze', ESCALATE: 'Escalate', SEND_CODE: 'SendCode', LIST_REQUESTS: 'ListRequests',
});

/** @param {any} schema @param {any} value @param {string} field @returns {Problem | null} */
function check(schema, value, field) {
  if (schema.$ref) return check(schemas[schema.$ref.split('/').pop()], value, field);
  const options = schema.anyOf ?? schema.oneOf;
  if (options) {
    const problems = options.map((/** @type {any} */ one) => check(one, value, field));
    return problems.includes(null) ? null : problems[0];
  }
  /** @param {string} error @param {string} expected */
  const wrong = (error, expected) => ({ error, field, expected });
  if ('const' in schema) return value === schema.const ? null : wrong('INVALID_VALUE', String(schema.const));
  const types = {
    null: value === null, string: typeof value === 'string', boolean: typeof value === 'boolean',
    integer: Number.isSafeInteger(value), number: typeof value === 'number',
    array: Array.isArray(value), object: value !== null && typeof value === 'object' && !Array.isArray(value),
  };
  if (schema.type && !types[/** @type {keyof typeof types} */ (schema.type)]) return wrong('WRONG_TYPE', schema.type);
  if (schema.enum && !schema.enum.includes(value)) return wrong('INVALID_VALUE', schema.enum.join(', '));
  if (value < schema.minimum || value > schema.maximum) return wrong('INVALID_VALUE', `${schema.minimum} to ${schema.maximum}`);
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) return wrong('INVALID_VALUE', 'a longer list');
    for (const item of value) {
      const problem = check(schema.items ?? {}, item, field);
      if (problem) return problem;
    }
  }
  if (schema.properties && types.object) {
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) return { error: 'MISSING_FIELD', field: name, expected: 'a value' };
    for (const [name, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, name)) return { error: 'UNKNOWN_FIELD', field: name, expected: 'no such field' };
      const problem = check(schema.properties[name], item, name);
      if (problem) return problem;
    }
  }
  return null;
}

/** @param {string} name @param {unknown} value */
export const problemWith = (name, value) => check(schemas[name], value, name);

const events = spec.webhooks.event.post.requestBody.content['application/json'].schema.discriminator.mapping;
/** @param {{ kind: string }} event */
export const eventProblem = (event) => check({ $ref: events[event.kind] }, event, event.kind);

const answers = Object.entries(spec.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, { responses }]) => ({
  method: method.toUpperCase(), path: new RegExp(`^${path.replace(/\{\w+\}/g, '[^/]+')}$`),
  status: Number(Object.keys(responses).find((code) => code.startsWith('2'))),
  schema: /** @type {any} */ (Object.entries(responses).find(([code]) => code.startsWith('2'))?.[1])?.content?.['application/json']?.schema,
})));
/** @param {string} method @param {string} path @param {number} status @param {unknown} body @returns {Problem | null} */
export function answerProblem(method, path, status, body) {
  const known = answers.find((one) => one.method === method && one.path.test(path));
  if (!known || (known.status !== status)) return { error: 'NOT_IN_SPEC', field: `${method} ${path}`, expected: String(known?.status) };
  return known.schema && !Buffer.isBuffer(body) ? check(known.schema, body, path) : null;
}
