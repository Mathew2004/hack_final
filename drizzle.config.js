import { defineConfig } from 'drizzle-kit';

// Used only to generate SQL from the schema. Migrations run through server/src/db/migrate.js.
export default defineConfig({
  dialect: 'postgresql',
  schema: './server/src/db/schema.js',
  out: './server/migrations',
});
