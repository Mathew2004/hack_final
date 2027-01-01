import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual,
} from 'node:crypto';

/** Compare secrets without revealing length or position. @param {string} a @param {string} b */
export function sameSecret(a, b) {
  /** @param {string} value */
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** Layout: 12-byte nonce, 16-byte tag, ciphertext. @param {Buffer} key @param {unknown} value */
export function seal(key, value) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

/** @param {Buffer} key @param {Buffer} sealed @returns {unknown} */
export function open(key, sealed) {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(sealed.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8'));
}

/** Same content gives the same value, whatever the key order. @param {Buffer} key @param {unknown} value */
export function fingerprint(key, value) {
  return createHmac('sha256', key).update(canonical(value)).digest('hex');
}

/** @param {unknown} value @returns {string} */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join() + ']';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return '{' + Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, item]) => JSON.stringify(name) + ':' + canonical(item)).join() + '}';
}
