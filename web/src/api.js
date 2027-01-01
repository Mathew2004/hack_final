/** The portal API. Every rule is enforced on the server, so this file only sends and reads JSON. */

/** What each error code means to a person. @type {Record<string, string>} */
const MESSAGES = {
  WRONG_LOGIN: 'Wrong email or password.',
  NOT_APPROVED: 'Your account is waiting for approval, or access is suspended.',
  SLOW_DOWN: 'Too many tries. Wait a few minutes.',
  INVALID_REQUEST: 'Check the form. A password needs at least 12 characters.',
  FORBIDDEN: 'You do not have access to this.',
  NOT_FOUND: 'Not found.',
};

export class ApiError extends Error {
  /** @param {string} code @param {number} status */
  constructor(code, status) {
    super(MESSAGES[code] ?? 'Something went wrong. Try again.');
    this.code = code;
    this.status = status;
  }
}

/** @param {string} path @param {{ method?: string, body?: object }} [options] @returns {Promise<any>} */
export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`/api${path}`, {
    method, credentials: 'same-origin',
    ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.error?.code ?? 'UNKNOWN', response.status);
  return data;
}
