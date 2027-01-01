const statuses = {
  NOT_FOUND: 404,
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
export function handleError(_error, _req, res, _next) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  sendError(res, 'INTERNAL_ERROR');
}
