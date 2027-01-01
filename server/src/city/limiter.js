/**
 * Allow `limit` calls in any `windowMs`. The City counts 10 a second as they arrive. A slow start can
 * push one group of calls into the next, so the window is a little longer than a second.
 * When calls wait, the lowest priority number goes first.
 * @param {{ limit?: number, windowMs?: number }} [options]
 */
export function createLimiter({ limit = 9, windowMs = 1150 } = {}) {
  /** @type {{ priority: number, go: () => void }[]} */
  const waiting = [];
  /** @type {number[]} */
  const recent = [];
  /** @type {NodeJS.Timeout | undefined} */
  let timer;

  function drain() {
    timer = undefined;
    const now = performance.now();
    while (recent.length && now - recent[0] >= windowMs) recent.shift();
    while (waiting.length && recent.length < limit) {
      recent.push(now);
      waiting.shift()?.go();
    }
    if (waiting.length) timer = setTimeout(drain, Math.ceil(windowMs - (now - recent[0])));
  }

  /** @param {number} priority @returns {Promise<void>} */
  return (priority) => new Promise((go) => {
    const at = waiting.findIndex((other) => other.priority > priority);
    waiting.splice(at < 0 ? waiting.length : at, 0, { priority, go });
    if (!timer) drain();
  });
}
