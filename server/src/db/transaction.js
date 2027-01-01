/**
 * @template T
 * @param {Pick<import('pg').Pool, 'connect'>} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function transaction(pool, work) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Never return a connection with uncertain transaction state to the pool.
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
