/** @param {number} n @param {Record<string, unknown>} [fields] */
export const event = (n, fields = {}) => ({
  run_id: 'R-1', n, kind: 'MESSAGE', at: '2027-01-01T23:10:00+06:00', ...fields,
});

/** @param {number} n @param {string} [bank] @param {Record<string, unknown>} [fields] */
export const joined = (n, bank = 'BCB', fields = {}) =>
  event(n, { kind: 'BANK_JOINED', bank, name: 'A bank', token: 'token-' + bank, ...fields });
