import { defineConfig } from 'drizzle-kit';

// T2 owns the schema content; T1 only fixes the locations.
export default defineConfig({
  schema: './src/server/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    // Direct (unpooled) connection: drizzle-kit and migrations must not go through PgBouncer.
    url: process.env.DATABASE_URL_UNPOOLED ?? '',
  },
  strict: true,
  verbose: true,
});
