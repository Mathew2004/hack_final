const statuses = {
  INVALID_EVENT: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  BODY_TOO_LARGE: 413,
  SERVICE_UNAVAILABLE: 503,
  INGRESS_DISABLED: 503,
  INTERNAL_ERROR: 500,
};

/**
 * @param {import('express').Response} res
 * @param {keyof typeof statuses} code
 */
export function sendError(res, code) {
  res.status(statuses[code]).json({ error: { code, requestId: res.locals.requestId } });
}

/** @type {import('express').ErrorRequestHandler} */
export function handleError(error, _req, res, _next) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  // Set by express.json.
  if (error?.type === 'entity.too.large') sendError(res, 'BODY_TOO_LARGE');
  else if (error?.status === 400) sendError(res, 'INVALID_EVENT');
  else sendError(res, 'INTERNAL_ERROR');
}
