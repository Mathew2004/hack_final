import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { orm } from './drizzle.js';

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url));

/** @param {import('pg').Pool} pool connected as the migration role */
export const runMigrations = (pool) => migrate(orm(pool), { migrationsFolder });
