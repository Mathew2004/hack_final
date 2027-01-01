import { drizzle } from 'drizzle-orm/node-postgres';
import { transaction } from './transaction.js';

/** @typedef {import('drizzle-orm/node-postgres').NodePgDatabase} Db */

/**
 * @param {import('pg').Pool | import('pg').PoolClient} client
 * @returns {Db}
 */
export const orm = (client) => drizzle({ client });

/**
 * One checked-out client for the whole transaction. Never do network work inside it.
 * @template T
 * @param {import('pg').Pool} pool
 * @param {(tx: Db) => Promise<T>} work
 */
export const inTransaction = (pool, work) => transaction(pool, (client) => work(orm(client)));
